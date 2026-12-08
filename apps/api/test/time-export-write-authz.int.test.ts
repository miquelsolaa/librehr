import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PERSONAS } from "./support/authz-matrix.js";
import { as } from "./support/fixture-app.js";
import {
  PERIOD,
  setupTimeExportFixture,
  type TimeExportFixture,
} from "./support/time-export-fixture.js";

// TIM-006: synchronous exports use per-employee scope; queueing is org-wide.
describe("time export authorization matrix", () => {
  let f: TimeExportFixture;
  beforeAll(async () => {
    f = await setupTimeExportFixture("txmatrix");
    const rules = Array.from({ length: 7 }, (_, i) => ({
      dayOfWeek: i + 1,
      expectedHours: i < 5 ? 8 : 0,
      breakMinutes: 0,
    }));
    const res = await f.app.request("/v1/schedules/assignments", {
      method: "POST",
      headers: as(f.a.admin, true),
      body: JSON.stringify({
        employeeId: f.a.peer.employeeId,
        name: "Fixture",
        effectiveFrom: "2026-01-01",
        minimumDailyRestHours: 12,
        rules,
      }),
    });
    expect(res.status).toBe(201);
  }, 90000);
  afterAll(async () => {
    if (f) await f.db.close();
  });
  describe("GET /v1/time/export", () => {
    it("applies organization-wide and employee scope to every role", async () => {
      const path = `/v1/time/export?${PERIOD}&scope=organization&format=csv`;
      expect((await f.app.request(path)).status).toBe(401);
      for (const role of PERSONAS) {
        const res = await f.app.request(path, { headers: as(f.a[role]) });
        expect(res.status).toBe(
          role === "admin" || role === "auditor" ? 200 : 403,
        );
      }
      for (const role of PERSONAS) {
        const res = await f.app.request(
          `/v1/time/export?${PERIOD}&employeeId=${f.a.report.employeeId}&format=csv`,
          { headers: as(f.a[role]) },
        );
        expect(res.status).toBe(role === "peer" ? 403 : 200);
      }
      const foreign = await f.app.request(
        `/v1/time/export?${PERIOD}&employeeId=${f.b.report.employeeId}&format=csv`,
        { headers: as(f.a.admin) },
      );
      expect(foreign.status).toBe(404);
      expect(await foreign.text()).not.toContain(f.b.report.email);
    });
  });
  describe("POST /v1/time/exports", () => {
    const body = {
      format: "csv",
      startDate: "2026-11-02",
      endDate: "2026-11-04",
    };
    // Each organization caps its active exports (EXPORT_IN_PROGRESS), so the
    // cross-tenant case reuses the admin job queued by the case above.
    const queuedBy: Partial<Record<"admin" | "auditor", string>> = {};
    it("queues only for admins and auditors and rejects a foreign organization id", async () => {
      const send = (headers: Record<string, string>, payload: unknown = body) =>
        f.app.request("/v1/time/exports", {
          method: "POST",
          headers: { ...headers, "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
      expect((await send({})).status).toBe(401);
      const before = await f.db.sql`SELECT id FROM time_exports ORDER BY id`;
      const audits = await f.db.sql`SELECT id FROM audit_log ORDER BY id`;
      expect(
        (await send(as(f.a.admin), { ...body, organizationId: f.b.orgId }))
          .status,
      ).toBe(400);
      for (const role of ["manager", "report", "peer"] as const)
        expect((await send(as(f.a[role]))).status).toBe(403);
      expect(await f.db.sql`SELECT id FROM time_exports ORDER BY id`).toEqual(
        before,
      );
      expect(await f.db.sql`SELECT id FROM audit_log ORDER BY id`).toEqual(
        audits,
      );
      for (const role of ["admin", "auditor"] as const) {
        const response = await send(as(f.a[role]));
        expect(response.status).toBe(202);
        const job = (await response.json()) as { exportId: string };
        queuedBy[role] = job.exportId;
        const [row] = await f.db.sql<
          { organization_id: string; requested_by: string }[]
        >`SELECT organization_id, requested_by FROM time_exports WHERE id = ${job.exportId}`;
        expect(row).toEqual({
          organization_id: f.a.orgId,
          requested_by: f.a[role].id,
        });
      }
    });
    it("hides tenant A's queued export from tenant B's admin (404, absent from the list)", async () => {
      const exportId = queuedBy.admin;
      if (!exportId) throw new Error("the admin export was not queued");
      for (const path of [
        `/v1/time/exports/${exportId}`,
        `/v1/time/exports/${exportId}/download`,
      ]) {
        const res = await f.app.request(path, { headers: as(f.b.admin) });
        expect(res.status).toBe(404);
        const text = await res.text();
        expect(text).not.toContain(f.a.admin.email);
        expect(text).not.toContain(f.a.orgId);
      }
      const list = await f.app.request("/v1/time/exports", {
        headers: as(f.b.admin),
      });
      expect(list.status).toBe(200);
      const listText = await list.text();
      expect(listText).not.toContain(exportId);
      expect(listText).not.toContain(f.a.orgId);
    });
  });
});
