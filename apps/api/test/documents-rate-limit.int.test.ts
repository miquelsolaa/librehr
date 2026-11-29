import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  getTestDatabase,
  seedScopedOrg,
  type FixturePerson,
  type ScopedOrgFixture,
  type TestDatabase,
} from "@librehr/testing";
import { runMigrations } from "@librehr/db/migrate";
import type { ProblemDetails } from "@librehr/contracts";
import { createApp } from "../src/app.js";
import type { StoragePort } from "../src/ports/storage.js";
import type { DocumentRateLimits } from "../src/routes/document-rate-limits.js";
import { as, fixtureAuthPort } from "./support/fixture-app.js";
import { isolatedRateLimitStore } from "./support/rate-limit.js";

class MemoryStorage implements StoragePort {
  readonly files = new Map<string, Buffer>();
  async put(key: string, data: Buffer) {
    this.files.set(key, data);
    return key;
  }
  async get(key: string) {
    return this.files.get(key) ?? null;
  }
  async delete(key: string) {
    this.files.delete(key);
  }
}

const PDF = Buffer.from("%PDF-1.7\n%fixture\n").toString("base64");
const max = 2;
const tight = { windowMs: 60_000, max };

// Uploads, downloads, bulk payslips, template renders (DOC-001, DOC-004,
// DOC-005, DOC-007) and the CSV import (EMP-006) hold whole files or CSVs in
// memory: each is capped per user.
describe("document and import rate limits", () => {
  let db: TestDatabase;
  let a: ScopedOrgFixture;
  let b: ScopedOrgFixture;
  const storage = new MemoryStorage();

  /** An app with its own counters and the given limits. */
  const appWith = async (
    documentRateLimits: Partial<DocumentRateLimits>,
    employeeImport?: { windowMs: number; max: number },
  ) => {
    const sql = await db.appSql();
    return createApp({
      sql,
      storagePort: storage,
      authPort: fixtureAuthPort([a.admin, a.manager, a.report, b.admin]),
      rateLimitStore: isolatedRateLimitStore(sql),
      trustProxy: 1,
      rateLimits: { documents: documentRateLimits, employeeImport },
    });
  };
  type App = Awaited<ReturnType<typeof appWith>>;

  let ipCounter = 0;
  const send = (
    app: App,
    method: "GET" | "POST",
    path: string,
    who: FixturePerson | null,
    body?: unknown,
  ) =>
    app.request(path, {
      method,
      headers: {
        ...(who ? as(who, true) : { "Content-Type": "application/json" }),
        // A new address per request: the per-user budget must still hold.
        "X-Forwarded-For": `198.51.100.${(ipCounter++ % 250) + 1}`,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

  const expect429 = async (res: Response) => {
    expect(res.status).toBe(429);
    expect(res.headers.get("content-type")).toContain(
      "application/problem+json",
    );
    expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(((await res.json()) as ProblemDetails).code).toBe(
      "RATE_LIMIT_EXCEEDED",
    );
  };

  const uploadBody = (org: ScopedOrgFixture) => ({
    employeeId: org.report.employeeId,
    title: "Contract",
    category: "contracts",
    filename: "contract.pdf",
    mimeType: "application/pdf",
    fileDataBase64: PDF,
  });

  beforeAll(async () => {
    const database = await getTestDatabase();
    if (!database) throw new Error("Docker is required for this suite");
    db = database;
    await runMigrations(db.connectionString);
    a = await seedScopedOrg(db.sql, "drl-a");
    b = await seedScopedOrg(db.sql, "drl-b");
  }, 60000);
  afterAll(async () => {
    if (db) await db.close();
  });

  describe("POST /v1/documents", () => {
    it("caps uploads per user, before the body is validated", async () => {
      const app = await appWith({ upload: tight });
      for (let i = 0; i < max; i++) {
        const res = await send(app, "POST", "/v1/documents", a.admin, {
          ...uploadBody(a),
        });
        expect(res.status).toBe(201);
      }
      const before = storage.files.size;
      await expect429(
        await send(app, "POST", "/v1/documents", a.admin, uploadBody(a)),
      );
      // An invalid body is refused by the limit too: it runs first.
      await expect429(await send(app, "POST", "/v1/documents", a.admin, {}));
      expect(storage.files.size).toBe(before);

      // Other users, in the same or another organization, keep their budget.
      const other = await send(
        app,
        "POST",
        "/v1/documents",
        b.admin,
        uploadBody(b),
      );
      expect(other.status).toBe(201);
    });

    it("still answers 401, 403 and 422 below the limit", async () => {
      const app = await appWith({ upload: { windowMs: 60_000, max: 10 } });
      expect(
        (await send(app, "POST", "/v1/documents", null, uploadBody(a))).status,
      ).toBe(401);
      expect(
        (await send(app, "POST", "/v1/documents", a.report, uploadBody(a)))
          .status,
      ).toBe(403);
      expect(
        (await send(app, "POST", "/v1/documents", a.admin, {})).status,
      ).toBe(422);
      // Cross-tenant reads are covered on download and render below. POST
      // /documents not checking employeeId against the tenant is tracked in
      // https://github.com/miquelsolaa/librehr/pull/246 (it.fails case in
      // documents-upload.int.test.ts).
    });
  });

  describe("GET /v1/documents/:id/download", () => {
    it("caps downloads per user and keeps tenants apart", async () => {
      const app = await appWith({ download: tight });
      const created = await send(
        app,
        "POST",
        "/v1/documents",
        a.admin,
        uploadBody(a),
      );
      const { id } = (await created.json()) as { id: string };
      const path = `/v1/documents/${id}/download`;

      for (let i = 0; i < max; i++) {
        expect((await send(app, "GET", path, a.admin)).status).toBe(200);
      }
      await expect429(await send(app, "GET", path, a.admin));

      // Another organization's admin is not limited, and gets no data.
      expect((await send(app, "GET", path, b.admin)).status).toBe(404);
      expect((await send(app, "GET", path, null)).status).toBe(401);
    });
  });

  describe("POST /v1/documents/payslips/bulk", () => {
    it("caps bulk requests per user", async () => {
      const app = await appWith({ bulkPayslips: tight });
      const body = {
        dryRun: true,
        files: [
          {
            filename: `nomina_${a.report.email.split("@")[0]}_2026-01.pdf`,
            mimeType: "application/pdf",
            fileDataBase64: PDF,
          },
        ],
      };
      const path = "/v1/documents/payslips/bulk";
      for (let i = 0; i < max; i++) {
        expect((await send(app, "POST", path, a.admin, body)).status).toBe(200);
      }
      await expect429(await send(app, "POST", path, a.admin, body));
      expect((await send(app, "POST", path, b.admin, body)).status).toBe(200);
      expect((await send(app, "POST", path, a.report, body)).status).toBe(403);
    });
  });

  describe("POST /v1/documents/templates/:id/render", () => {
    it("caps renders per user", async () => {
      const app = await appWith({ render: tight });
      const created = await send(
        app,
        "POST",
        "/v1/documents/templates",
        a.admin,
        {
          name: "Welcome",
          category: "contracts",
          content: "Hello {{employee.firstName}}",
        },
      );
      expect(created.status).toBe(200);
      const { id } = (await created.json()) as { id: string };
      const path = `/v1/documents/templates/${id}/render`;
      const body = { employeeId: a.report.employeeId };

      for (let i = 0; i < max; i++) {
        expect((await send(app, "POST", path, a.admin, body)).status).toBe(200);
      }
      await expect429(await send(app, "POST", path, a.admin, body));
      // Another organization's admin cannot render this template.
      expect((await send(app, "POST", path, b.admin, body)).status).toBe(404);
      expect((await send(app, "POST", path, a.report, body)).status).toBe(403);
    });
  });

  describe("POST /v1/employees/import", () => {
    it("caps imports per user, dry runs included", async () => {
      const app = await appWith({}, tight);
      const body = { csvContent: "not,a,valid\ncsv", dryRun: true };
      const path = "/v1/employees/import";
      for (let i = 0; i < max; i++) {
        const res = await send(app, "POST", path, a.admin, body);
        expect(res.status).not.toBe(429);
        expect(res.status).toBeLessThan(500);
      }
      await expect429(await send(app, "POST", path, a.admin, body));
      await expect429(await send(app, "POST", path, a.admin, {}));

      const other = await send(app, "POST", path, b.admin, body);
      expect(other.status).not.toBe(429);
      expect((await send(app, "POST", path, a.report, body)).status).toBe(403);
      expect((await send(app, "POST", path, null, body)).status).toBe(401);
    });
  });
});
