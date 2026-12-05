import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  getTestDatabase,
  seedScopedOrg,
  type ScopedOrgFixture,
  type TestDatabase,
} from "@librehr/testing";
import { runMigrations } from "@librehr/db/migrate";
import { createApp } from "../src/app.js";
import { as, fixtureAuthPort } from "./support/fixture-app.js";
import type { ProblemDetails } from "@librehr/contracts";

describe("Documents & Lifecycle API Integration Tests (DOC-001 - DOC-005, ONB-001 - ONB-002, EMP-006, ADM-004)", () => {
  let db: TestDatabase;
  let org: ScopedOrgFixture;
  let app: ReturnType<typeof createApp>;

  beforeAll(async () => {
    const database = await getTestDatabase();
    if (!database)
      throw new Error("Docker is required for route integration tests");
    db = database;
    await runMigrations(db.connectionString);
    org = await seedScopedOrg(db.sql, "documents-lifecycle");
    app = createApp({
      sql: await db.appSql(),
      authPort: fixtureAuthPort([org.admin, org.report]),
    });
  }, 60_000);

  afterAll(async () => {
    await db?.close();
  });

  it("rejects unauthorized document list without credentials", async () => {
    const res = await app.request("/v1/documents", {
      method: "GET",
    });

    expect(res.status).toBe(401);
  });

  it("prevents employee from listing another employee's documents", async () => {
    const res = await app.request(
      `/v1/documents?employeeId=${org.peer.employeeId}`,
      {
        headers: as(org.report),
      },
    );

    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: "FORBIDDEN" });
  });

  it("validates document upload payload structure", async () => {
    const res = await app.request("/v1/documents", {
      method: "POST",
      headers: as(org.admin, true),
      body: JSON.stringify({
        // missing required fields
        category: "contracts",
      }),
    });

    expect(res.status).toBe(422);
    const prob = (await res.json()) as ProblemDetails;
    expect(prob.code).toBe("VALIDATION_ERROR");
  });

  it("validates bulk payslips payload structure", async () => {
    const res = await app.request("/v1/documents/payslips/bulk", {
      method: "POST",
      headers: as(org.admin, true),
      body: JSON.stringify({
        files: [],
      }),
    });

    // Valid schema (empty files list)
    expect(res.status).toBe(200);
  });

  it("assigns an offboarding template as an offboarding checklist", async () => {
    const headers = as(org.admin, true);
    const template = await app.request("/v1/checklists/templates", {
      method: "POST",
      headers,
      body: JSON.stringify({
        name: "Return equipment",
        type: "offboarding",
        tasks: [{ title: "Return laptop", assignedRole: "employee" }],
      }),
    });
    expect(template.status).toBe(201);
    const { id } = (await template.json()) as { id: string };
    const checklist = await app.request("/v1/checklists/instances", {
      method: "POST",
      headers,
      body: JSON.stringify({
        templateId: id,
        employeeId: org.report.employeeId,
        baseDate: "2026-11-30",
      }),
    });
    expect(checklist.status).toBe(201);
    expect(await checklist.json()).toMatchObject({
      templateId: id,
      type: "offboarding",
      totalTasks: 1,
    });
  });

  it("prevents employee from instantiating checklists", async () => {
    const res = await app.request("/v1/checklists/instances", {
      method: "POST",
      headers: as(org.report, true),
      body: JSON.stringify({
        templateId: "00000000-0000-0000-0000-000000000001",
        employeeId: "eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee",
        baseDate: "2026-11-01",
      }),
    });

    expect(res.status).toBe(403);
    const prob = (await res.json()) as ProblemDetails;
    expect(prob.code).toBe("FORBIDDEN");
  });

  it("validates employee bulk CSV import schema", async () => {
    const res = await app.request("/v1/employees/import", {
      method: "POST",
      headers: as(org.admin, true),
      body: JSON.stringify({
        csvContent:
          "first_name,last_name,email,tax_id,hire_date,job_title,contract_type\nInvalid,Row,bad-email,12345,2026-01-01,Dev,indefinido",
        dryRun: true,
      }),
    });

    expect(res.status).toBe(200);
    const report = (await res.json()) as { valid: boolean; errors: unknown[] };
    expect(report.valid).toBe(false);
    expect(report.errors.length).toBeGreaterThan(0);
  });

  // Someone else's existing record is a 403 (dsr.int.test.ts); an unknown
  // id is a 404 for every caller, like any other employee route.
  it("returns 404 for an unknown employee's DSR dump to a non-admin", async () => {
    const res = await app.request(
      "/v1/employees/99999999-9999-9999-9999-999999999999/dsr-export",
      {
        headers: as(org.report),
      },
    );

    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ code: "NOT_FOUND" });
  });

  it("handles mark all notifications as read (NOT-002)", async () => {
    const unauthRes = await app.request("/v1/notifications/read-all", {
      method: "POST",
    });
    expect(unauthRes.status).toBe(401);

    const authRes = await app.request("/v1/notifications/read-all", {
      method: "POST",
      headers: as(org.report),
    });
    expect(authRes.status).toBe(200);
    expect(await authRes.json()).toMatchObject({ success: true });
  });

  it("handles document acknowledgement endpoints (DOC-006)", async () => {
    const docId = "00000000-0000-0000-0000-000000000001";

    // Unauthenticated acknowledgement is rejected
    const unauthRes = await app.request(`/v1/documents/${docId}/acknowledge`, {
      method: "POST",
    });
    expect(unauthRes.status).toBe(401);

    // An authenticated employee receives 404 for an unknown document.
    const ackRes = await app.request(`/v1/documents/${docId}/acknowledge`, {
      method: "POST",
      headers: as(org.report),
    });
    expect(ackRes.status).toBe(404);

    // Fetch acknowledgements
    const listAckRes = await app.request(
      `/v1/documents/${docId}/acknowledgements`,
      {
        method: "GET",
        headers: as(org.admin),
      },
    );
    // Unknown documents are 404 now that receipts are scoped to the document.
    expect(listAckRes.status).toBe(404);
  });
});
