import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  CreateBucketCommand,
  ListObjectsV2Command,
  type S3Client,
} from "@aws-sdk/client-s3";
import {
  getTestDatabase,
  seedScopedOrg,
  startTestObjectStore,
  type ScopedOrgFixture,
  type TestDatabase,
  type TestObjectStore,
} from "@librehr/testing";
import { runMigrations } from "@librehr/db/migrate";
import { createApp } from "../src/app.js";
import {
  S3StorageAdapter,
  createS3Client,
  type S3StorageConfig,
} from "../src/adapters/storage-s3.js";
import {
  StorageUnavailableError,
  openStorage,
} from "../src/adapters/storage-open.js";
import { as, fixtureAuthPort } from "./support/fixture-app.js";

const BUCKET = "librehr-docs-test";
const PLAINTEXT = "%PDF-1.7\n%s3-fixture employment contract\n";

// DOC-004: S3-compatible storage against a real MinIO server, with the
// envelope encryption of the documents routes on top.
describe("S3 storage driver (DOC-004)", () => {
  let store: TestObjectStore;
  let config: S3StorageConfig;
  let client: S3Client;
  let adapter: S3StorageAdapter;

  beforeAll(async () => {
    const started = await startTestObjectStore();
    if (!started) throw new Error("Docker is required for this suite");
    store = started;
    config = {
      endpoint: store.endpoint,
      region: "us-east-1",
      bucket: BUCKET,
      accessKeyId: store.accessKeyId,
      secretAccessKey: store.secretAccessKey,
      forcePathStyle: true,
    };
    client = createS3Client(config);
    await client.send(new CreateBucketCommand({ Bucket: BUCKET }));
    adapter = new S3StorageAdapter(client, BUCKET);
  }, 120_000);

  afterAll(async () => {
    client?.destroy();
    if (store) await store.close();
  });

  const objectKeys = async (prefix: string) => {
    const out = await client.send(
      new ListObjectsV2Command({ Bucket: BUCKET, Prefix: prefix }),
    );
    return (out.Contents ?? []).map((o) => o.Key);
  };

  describe("adapter", () => {
    it("puts, gets and deletes an object", async () => {
      const key = "orgs/o1/docs/a-contract.pdf";
      await expect(
        adapter.put(key, Buffer.from("bytes"), "application/octet-stream"),
      ).resolves.toBe(key);
      expect((await adapter.get(key))?.toString()).toBe("bytes");

      await adapter.delete(key);
      expect(await adapter.get(key)).toBeNull();
    });

    it("returns null for a missing key and deletes it without error", async () => {
      expect(await adapter.get("orgs/o1/docs/never-written")).toBeNull();
      await expect(
        adapter.delete("orgs/o1/docs/never-written"),
      ).resolves.toBeUndefined();
    });

    it.each(["", "/abs/key", "orgs/../escape", "orgs//double", "a\0b"])(
      "refuses the invalid key %j",
      async (key) => {
        await expect(adapter.put(key, Buffer.from("x"), "x/y")).rejects.toThrow(
          "Invalid storage key",
        );
      },
    );

    it("surfaces a missing bucket instead of reading it as no file", async () => {
      const other = new S3StorageAdapter(client, "librehr-no-such-bucket");
      await expect(other.get("orgs/o1/docs/x")).rejects.toThrow();
    });
  });

  describe("openStorage", () => {
    it("opens a reachable bucket", async () => {
      const opened = await openStorage({
        STORAGE_DRIVER: "s3",
        STORAGE_LOCAL_DIR: "./unused",
        STORAGE_S3: config,
      });
      expect(opened).toBeInstanceOf(S3StorageAdapter);
    });

    it.each([
      ["a missing bucket", { bucket: "librehr-no-such-bucket" }],
      ["wrong keys", { secretAccessKey: "not-the-secret" }],
    ])("refuses %s with StorageUnavailableError", async (_label, change) => {
      await expect(
        openStorage({
          STORAGE_DRIVER: "s3",
          STORAGE_LOCAL_DIR: "./unused",
          STORAGE_S3: { ...config, ...change },
        }),
      ).rejects.toBeInstanceOf(StorageUnavailableError);
    });
  });

  describe("documents routes on S3", () => {
    let db: TestDatabase;
    let app: ReturnType<typeof createApp>;
    let org: ScopedOrgFixture;

    beforeAll(async () => {
      const database = await getTestDatabase();
      if (!database) throw new Error("Docker is required for this suite");
      db = database;
      await runMigrations(db.connectionString);
      org = await seedScopedOrg(db.sql, "s3-docs");
      app = createApp({
        sql: await db.appSql(),
        storagePort: adapter,
        authPort: fixtureAuthPort([org.admin, org.report]),
      });
    }, 120_000);

    afterAll(async () => {
      if (db) await db.close();
    });

    it("stores only ciphertext in the bucket and downloads the original", async () => {
      const res = await app.request("/v1/documents", {
        method: "POST",
        headers: as(org.admin, true),
        body: JSON.stringify({
          employeeId: org.report.employeeId,
          title: "Contract",
          category: "contracts",
          filename: "contract.pdf",
          mimeType: "application/pdf",
          fileDataBase64: Buffer.from(PLAINTEXT).toString("base64"),
        }),
      });
      expect(res.status).toBe(201);
      const { id } = (await res.json()) as { id: string };

      const keys = await objectKeys(`orgs/${org.orgId}/docs/`);
      expect(keys).toHaveLength(1);
      const stored = await adapter.get(keys[0] as string);
      const raw = stored?.toString("utf-8") ?? "";
      expect(raw.length).toBeGreaterThan(0);
      expect(raw).not.toContain("employment contract");
      expect(raw).not.toContain(Buffer.from(PLAINTEXT).toString("base64"));

      const download = await app.request(`/v1/documents/${id}/download`, {
        headers: as(org.report),
      });
      expect(download.status).toBe(200);
      const body = (await download.json()) as { fileDataBase64: string };
      expect(Buffer.from(body.fileDataBase64, "base64").toString()).toBe(
        PLAINTEXT,
      );
    });
  });
});
