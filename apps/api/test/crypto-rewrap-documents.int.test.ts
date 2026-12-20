import crypto from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import postgres, { type Sql } from "postgres";
import { getTestDatabase, type TestDatabase } from "@librehr/testing";
import { runMigrations } from "@librehr/db/migrate";
import {
  configureEnvelopeKeys,
  decryptEnvelope,
  encryptEnvelope,
  type RewrapLogger,
} from "@librehr/db";
import type { StoragePort } from "../src/ports/storage.js";
import {
  DOCUMENT_FILE_COUNTS_KEY,
  rewrapOrganizationDocuments,
} from "../src/lib/document-file-rewrap.js";

class MemoryStorage implements StoragePort {
  readonly files = new Map<string, Buffer>();
  async put(key: string, data: Buffer): Promise<string> {
    this.files.set(key, Buffer.from(data));
    return key;
  }
  async get(key: string): Promise<Buffer | null> {
    return this.files.get(key) ?? null;
  }
  async delete(key: string): Promise<void> {
    this.files.delete(key);
  }
}

// Audit finding 37: key rotation must also re-encrypt stored document files,
// or removing the previous key (as the guides say once the rewrap reports no
// failures) makes every earlier payslip and contract unreadable.
describe("crypto rewrap of document files", () => {
  let db: TestDatabase;
  let owner: Sql;
  const storage = new MemoryStorage();
  const oldKey = crypto.randomBytes(32);
  const newKey = crypto.randomBytes(32);
  const org = "d0000000-0000-0000-0000-00000000000a";
  const otherOrg = "d0000000-0000-0000-0000-00000000000b";
  const userId = "d0000000-0000-0000-0000-0000000000a1";
  const FILES = {
    old: "PAYSLIP-CONTENT-UNDER-OLD-KEY",
    current: "CONTRACT-CONTENT-UNDER-NEW-KEY",
    other: "OTHER-ORG-CONTENT",
  };
  const versionIds: Record<string, string> = {};
  const entries: Record<string, unknown>[] = [];
  const logger: RewrapLogger = {
    info: (e) => entries.push(e),
    warn: (e) => entries.push(e),
  };

  const rotated = () =>
    configureEnvelopeKeys({
      active: { id: "k2", key: newKey.toString("base64") },
      previous: [{ id: "k1", key: oldKey.toString("base64") }],
    });

  async function addVersion(
    organizationId: string,
    name: string,
    content: string,
    sealed: string | null,
    hash = crypto.createHash("sha256").update(content).digest("hex"),
  ): Promise<void> {
    const storageKey = `orgs/${organizationId}/docs/${name}.pdf`;
    if (sealed !== null) storage.files.set(storageKey, Buffer.from(sealed));
    const [doc] = await db.sql<{ id: string }[]>`
      INSERT INTO documents (organization_id, title, category, created_by_id)
      VALUES (${organizationId}, ${name}, 'payslips', ${userId}) RETURNING id`;
    const [version] = await db.sql<{ id: string }[]>`
      INSERT INTO document_versions (organization_id, document_id, version_number,
        filename, mime_type, size_bytes, sha256_hash, storage_key, uploaded_by_id)
      VALUES (${organizationId}, ${doc!.id}, 1, ${`${name}.pdf`}, 'application/pdf',
        ${content.length}, ${hash}, ${storageKey}, ${userId}) RETURNING id`;
    versionIds[name] = version!.id;
  }

  const seal = (content: string, key: Buffer, keyId: string) =>
    encryptEnvelope(Buffer.from(content).toString("base64"), key, keyId);

  async function storageKeyOf(name: string): Promise<string> {
    const [row] = await db.sql<{ k: string }[]>`
      SELECT storage_key AS k FROM document_versions WHERE id = ${versionIds[name]!}`;
    return row!.k;
  }

  /** Reads a file the way the download route does, with the current keys. */
  async function download(name: string): Promise<string> {
    const stored = storage.files.get(await storageKeyOf(name));
    if (!stored) throw new Error("file missing");
    return Buffer.from(
      decryptEnvelope(stored.toString("utf-8")),
      "base64",
    ).toString("utf-8");
  }

  beforeAll(async () => {
    const database = await getTestDatabase();
    if (!database) throw new Error("Docker is required for integration tests");
    db = database;
    await runMigrations(db.connectionString);
    owner = postgres(db.connectionString, { max: 2, onnotice: () => {} });
    rotated();
    await db.sql`INSERT INTO organizations (id, name, slug) VALUES
      (${org}, 'Doc Rewrap', 'doc-rewrap-a'), (${otherOrg}, 'Other', 'doc-rewrap-b')
      ON CONFLICT (id) DO NOTHING`;
    await db.sql`INSERT INTO users (id, email, name)
      VALUES (${userId}, 'doc-rewrap@example.test', 'U') ON CONFLICT (id) DO NOTHING`;
    // Uploaded before the rotation (and by a release whose label was "v1").
    await addVersion(org, "old", FILES.old, seal(FILES.old, oldKey, "v1"));
    await addVersion(
      org,
      "current",
      FILES.current,
      seal(FILES.current, newKey, "k2"),
    );
    await addVersion(
      otherOrg,
      "other",
      FILES.other,
      seal(FILES.other, oldKey, "k1"),
    );
  }, 120000);

  afterAll(async () => {
    configureEnvelopeKeys(undefined);
    if (owner) await owner.end();
    if (db) await db.close();
  });

  it("--dry-run counts the files to rewrap and writes nothing", async () => {
    const before = new Map(storage.files);
    const counts = await rewrapOrganizationDocuments(owner, storage, org, {
      dryRun: true,
      logger,
    });
    expect(counts[DOCUMENT_FILE_COUNTS_KEY]).toMatchObject({
      scanned: 2,
      current: 1,
      rewrapped: 1,
      failed: 0,
    });
    expect(storage.files).toEqual(before);
    expect(await storageKeyOf("old")).toBe(`orgs/${org}/docs/old.pdf`);
  });

  it("re-encrypts old files so they open once the previous key is removed", async () => {
    const currentKey = await storageKeyOf("current");
    const currentBytes = storage.files.get(currentKey);
    const counts = await rewrapOrganizationDocuments(owner, storage, org, {
      logger,
    });
    expect(counts[DOCUMENT_FILE_COUNTS_KEY]).toMatchObject({
      rewrapped: 1,
      current: 1,
      failed: 0,
    });
    // The old copy is gone and the new one names the active key, not the file.
    expect(storage.files.has(`orgs/${org}/docs/old.pdf`)).toBe(false);
    const moved = await storageKeyOf("old");
    expect(moved).toMatch(new RegExp(`^orgs/${org}/docs/[0-9a-f-]{36}$`));
    expect(
      JSON.parse(storage.files.get(moved)!.toString("utf-8")),
    ).toMatchObject({ keyId: "k2" });
    // A current file is left byte for byte.
    expect(await storageKeyOf("current")).toBe(currentKey);
    expect(storage.files.get(currentKey)).toEqual(currentBytes);

    configureEnvelopeKeys({
      active: { id: "k2", key: newKey.toString("base64") },
    });
    try {
      expect(await download("old")).toBe(FILES.old);
      expect(await download("current")).toBe(FILES.current);
    } finally {
      rotated();
    }
    const audit = await db.sql<{ metadata: unknown }[]>`
      SELECT metadata FROM audit_log
      WHERE action = 'crypto.rewrap' AND organization_id = ${org}`;
    expect(audit).toHaveLength(1);
  });

  it("stays inside the organization it was given", async () => {
    expect(await storageKeyOf("other")).toBe(`orgs/${otherOrg}/docs/other.pdf`);
  });

  it("is idempotent: a second run rewrites nothing", async () => {
    const before = new Map(storage.files);
    const counts = await rewrapOrganizationDocuments(owner, storage, org, {
      logger,
    });
    expect(counts[DOCUMENT_FILE_COUNTS_KEY]).toMatchObject({
      current: 2,
      rewrapped: 0,
    });
    expect(storage.files).toEqual(before);
  });

  it("leaves unreadable, missing or altered files unchanged and reports them", async () => {
    await addVersion(
      org,
      "lost",
      "LOST",
      seal("LOST", crypto.randomBytes(32), "k0"),
    );
    await addVersion(org, "missing", "MISSING", null);
    await addVersion(
      org,
      "altered",
      "ALTERED",
      seal("ALTERED", oldKey, "k1"),
      "0".repeat(64),
    );
    const warnings: Record<string, unknown>[] = [];
    const counts = await rewrapOrganizationDocuments(owner, storage, org, {
      logger: { info: () => {}, warn: (e) => warnings.push(e) },
    });
    expect(counts[DOCUMENT_FILE_COUNTS_KEY]?.failed).toBe(3);
    expect(await storageKeyOf("lost")).toBe(`orgs/${org}/docs/lost.pdf`);
    expect(await storageKeyOf("altered")).toBe(`orgs/${org}/docs/altered.pdf`);
    expect(warnings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          versionId: versionIds["lost"],
          code: "ENVELOPE_AUTH_FAILED",
        }),
        expect.objectContaining({
          versionId: versionIds["missing"],
          code: "FILE_MISSING",
        }),
        expect.objectContaining({
          versionId: versionIds["altered"],
          code: "HASH_MISMATCH",
        }),
      ]),
    );
    entries.push(...warnings);
  });

  it("never logs file contents, names or storage keys", () => {
    const logged = JSON.stringify(entries);
    expect(entries.length).toBeGreaterThan(0);
    for (const value of [...Object.values(FILES), "old.pdf", "docs/"]) {
      expect(logged).not.toContain(value);
    }
  });
});
