import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  bootTwoTenantApp,
  describeEndpoint,
  PERSONAS,
  type TwoTenantContext,
} from "./support/authz-matrix.js";
import { as } from "./support/fixture-app.js";

// TIM-003/006: correction and export lists respect tenant and user scope.
describe("time read authorization", () => {
  let ctx: TwoTenantContext;
  let correctionA: string;
  let correctionPeer: string;
  let correctionB: string;
  let exportA: string;
  let exportB: string;
  let readyExport: string;
  let readyExportB: string;
  const file = Buffer.from("synthetic export");
  const get = () => ctx;

  beforeAll(async () => {
    ctx = await bootTwoTenantApp();
    for (const tenant of [ctx.a, ctx.b]) {
      await ctx.db.sql`
        INSERT INTO employments (organization_id, employee_id, job_title, start_date)
        SELECT organization_id, id, 'Fixture employee', '2020-01-01'
        FROM employees WHERE organization_id = ${tenant.orgId}`;
    }
    const correction = async (orgId: string, employeeId: string) => {
      const [row] = await ctx.db.sql<{ id: string }[]>`
        INSERT INTO time_corrections
          (organization_id, employee_id, proposed_event_type, proposed_occurred_at, reason)
        VALUES (${orgId}, ${employeeId}, 'clock_in', '2030-01-02T08:00:00Z', 'Fixture')
        RETURNING id`;
      if (!row) throw new Error("Missing correction fixture");
      return row.id;
    };
    correctionA = await correction(ctx.a.orgId, ctx.a.report.employeeId);
    correctionPeer = await correction(ctx.a.orgId, ctx.a.peer.employeeId);
    correctionB = await correction(ctx.b.orgId, ctx.b.report.employeeId);

    const job = async (orgId: string, userId: string) => {
      const [row] = await ctx.db.sql<{ id: string }[]>`
        INSERT INTO time_exports
          (organization_id, requested_by, format, locale, period_start, period_end, employee_days)
        VALUES (${orgId}, ${userId}, 'csv', 'en', '2030-01-01', '2030-01-31', 31)
        RETURNING id`;
      if (!row) throw new Error("Missing export fixture");
      return row.id;
    };
    exportA = await job(ctx.a.orgId, ctx.a.admin.id);
    exportB = await job(ctx.b.orgId, ctx.b.admin.id);
    const readyJob = async (orgId: string, userId: string) => {
      const [row] = await ctx.db.sql<{ id: string }[]>`
        INSERT INTO time_exports
          (organization_id, requested_by, format, locale, period_start, period_end,
           employee_days, status, content_hash, employee_count, byte_size, completed_at, expires_at)
        VALUES (${orgId}, ${userId}, 'csv', 'en', '2030-01-01', '2030-01-31',
          31, 'ready', ${createHash("sha256").update(file).digest("hex")}, 1, ${file.length},
          now(), now() + interval '1 day') RETURNING id`;
      if (!row) throw new Error("Missing ready export fixture");
      await ctx.db
        .sql`INSERT INTO time_export_files (organization_id, export_id, content)
        VALUES (${orgId}, ${row.id}, ${file})`;
      return row.id;
    };
    readyExport = await readyJob(ctx.a.orgId, ctx.a.admin.id);
    readyExportB = await readyJob(ctx.b.orgId, ctx.b.admin.id);
  }, 60000);

  afterAll(async () => {
    if (ctx) await ctx.db.close();
  });

  describeEndpoint(get, {
    method: "GET",
    route: "/v1/time/corrections",
    path: () => "/v1/time/corrections",
    allow: PERSONAS,
    deny: [],
    success: {
      status: 200,
      assert: (body, c, who) => {
        const ids = (body as { id: string }[]).map((item) => item.id);
        expect(ids).not.toContain(correctionB);
        if (
          [
            c.a.admin.id,
            c.a.manager.id,
            c.a.report.id,
            c.a.auditor.id,
          ].includes(who.id)
        ) {
          expect(ids).toContain(correctionA);
        } else {
          expect(ids).not.toContain(correctionA);
        }
        if ([c.a.admin.id, c.a.peer.id, c.a.auditor.id].includes(who.id)) {
          expect(ids).toContain(correctionPeer);
        } else {
          expect(ids).not.toContain(correctionPeer);
        }
      },
    },
    crossTenant: [
      {
        label: "employee of another tenant",
        request: (c) => ({
          path: `/v1/time/corrections?employeeId=${c.b.report.employeeId}`,
        }),
        expect: 200,
      },
    ],
  });

  describeEndpoint(get, {
    method: "GET",
    route: "/v1/time/exports",
    path: () => "/v1/time/exports",
    allow: ["admin", "auditor"],
    deny: ["manager", "report", "peer"],
    success: {
      status: 200,
      assert: (body, c, who) => {
        const text = JSON.stringify(body);
        expect(text).not.toContain(exportB);
        if (who.id === c.a.admin.id) expect(text).toContain(exportA);
        else expect(text).not.toContain(exportA);
      },
    },
    crossTenant: [
      {
        label: "ignores another organization id",
        request: (c) => ({
          path: `/v1/time/exports?organizationId=${c.b.orgId}`,
        }),
        expect: 200,
      },
    ],
  });

  it("does not return another tenant's corrections for an employee filter", async () => {
    const response = await ctx.app.request(
      `/v1/time/corrections?employeeId=${ctx.b.report.employeeId}`,
      { headers: as(ctx.a.admin) },
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual([]);
  });

  describeEndpoint(get, {
    method: "GET",
    route: "/v1/time/export/employees",
    path: () =>
      "/v1/time/export/employees?startDate=2030-01-01&endDate=2030-01-31",
    allow: PERSONAS,
    deny: [],
    success: {
      status: 200,
      assert: (body, c, who) => {
        const items = (body as { items: { id: string; name: string }[] }).items;
        const ids = items.map((item) => item.id);
        expect(ids).not.toContain(c.b.report.employeeId);
        if (
          [
            c.a.admin.id,
            c.a.manager.id,
            c.a.report.id,
            c.a.auditor.id,
          ].includes(who.id)
        ) {
          expect(ids).toContain(c.a.report.employeeId);
        } else {
          expect(ids).not.toContain(c.a.report.employeeId);
        }
        if ([c.a.admin.id, c.a.peer.id, c.a.auditor.id].includes(who.id)) {
          expect(ids).toContain(c.a.peer.employeeId);
        } else {
          expect(ids).not.toContain(c.a.peer.employeeId);
        }
        for (const item of items) {
          expect(Object.keys(item).sort()).toEqual(["id", "name"]);
        }
      },
    },
    crossTenant: [
      {
        label: "ignores another organization id",
        request: (c) => ({
          path: `/v1/time/export/employees?startDate=2030-01-01&endDate=2030-01-31&organizationId=${c.b.orgId}`,
        }),
        expect: 200,
      },
    ],
  });

  describe("GET /v1/time/exports/:id", () => {
    it("requires authentication", async () => {
      expect(
        (await ctx.app.request(`/v1/time/exports/${exportA}`)).status,
      ).toBe(401);
    });

    it.each(PERSONAS)(
      "restricts a job to its requester for %s",
      async (who) => {
        const response = await ctx.app.request(`/v1/time/exports/${exportA}`, {
          headers: as(ctx.a[who]),
        });
        expect(response.status).toBe(who === "admin" ? 200 : 404);
      },
    );

    it("does not return a job from another tenant", async () => {
      const response = await ctx.app.request(`/v1/time/exports/${exportB}`, {
        headers: as(ctx.a.admin),
      });
      expect(response.status).toBe(404);
      expect(await response.text()).not.toContain(ctx.b.orgId);
    });
  });

  describe("GET /v1/time/exports/:id/download", () => {
    it("requires authentication", async () => {
      expect(
        (await ctx.app.request(`/v1/time/exports/${readyExport}/download`))
          .status,
      ).toBe(401);
    });

    it.each(PERSONAS)(
      "restricts export bytes to the requester for %s",
      async (who) => {
        const response = await ctx.app.request(
          `/v1/time/exports/${readyExport}/download`,
          {
            headers: as(ctx.a[who]),
          },
        );
        expect(response.status).toBe(who === "admin" ? 200 : 404);
        if (who === "admin")
          expect(Buffer.from(await response.arrayBuffer())).toEqual(
            Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), file]),
          );
      },
    );

    it("does not return bytes from another tenant", async () => {
      const response = await ctx.app.request(
        `/v1/time/exports/${readyExportB}/download`,
        {
          headers: as(ctx.a.admin),
        },
      );
      expect(response.status).toBe(404);
      expect(await response.text()).not.toContain(ctx.b.orgId);
    });
  });
});
