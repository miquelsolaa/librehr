import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  WorkingTimePolicySettingsSchema,
  type WorkingTimePolicyPatch,
} from "@librehr/contracts";
import { TokenRepository, withTenant } from "@librehr/db";
import { randomBytes } from "node:crypto";
import {
  bootTwoTenantApp,
  describeEndpoint,
  type TwoTenantContext,
} from "./support/authz-matrix.js";
import { as } from "./support/fixture-app.js";

const path = "/v1/settings/working-time";
const denied = ["manager", "report", "peer", "auditor"] as const;
const statutory = {
  minimumDailyRestHours: 12,
  maximumDailyHours: 9,
  maximumWeeklyHours: 40,
  weeklyHoursAveraging: "iso_week",
};

// TIM-005: the organization's working-time policy (migration 0083).
describe("working-time policy settings (TIM-005)", () => {
  let ctx: TwoTenantContext;

  beforeAll(async () => {
    ctx = await bootTwoTenantApp();
    await ctx.db.sql`
      INSERT INTO working_time_policies
        (organization_id, maximum_weekly_hours, weekly_hours_averaging)
      VALUES (${ctx.b.orgId}, 37.5, 'annual')
    `;
  });

  afterAll(async () => {
    await ctx?.db.close();
  });

  const patch = (body: unknown, who = ctx.a.admin) =>
    ctx.app.request(path, {
      method: "PATCH",
      headers: as(who, true),
      body: JSON.stringify(body),
    });

  const readB = async () => {
    const res = await ctx.app.request(path, { headers: as(ctx.b.admin) });
    return WorkingTimePolicySettingsSchema.parse(await res.json());
  };

  describeEndpoint(() => ctx, {
    method: "GET",
    route: "/v1/settings/working-time",
    path: () => path,
    allow: ["admin"],
    deny: denied,
    success: {
      status: 200,
      assert: (body) => {
        const settings = WorkingTimePolicySettingsSchema.parse(body);
        expect(settings.defaults).toEqual(statutory);
        expect(settings.policy.maximumWeeklyHours).not.toBe(37.5);
      },
    },
    crossTenant: [
      {
        label: "returns the caller's policy, never the other tenant's",
        request: () => ({}),
        expect: 200,
      },
    ],
  });

  describeEndpoint(() => ctx, {
    method: "PATCH",
    route: "/v1/settings/working-time",
    path: () => path,
    validBody: (): WorkingTimePolicyPatch => ({ maximumDailyHours: 10 }),
    invalidBody: () => ({ maximumWeeklyHours: 400 }),
    malformedJson: true,
    allow: ["admin"],
    deny: denied,
    success: {
      status: 200,
      assert: (body) => {
        const settings = WorkingTimePolicySettingsSchema.parse(body);
        expect(settings.configured).toBe(true);
        expect(settings.policy.maximumDailyHours).toBe(10);
      },
    },
    crossTenant: [
      {
        label: "changes only the caller's policy",
        request: () => ({ body: { maximumWeeklyHours: 30 } }),
        expect: 200,
        verify: async () => {
          const settings = await readB();
          expect(settings.policy).toEqual({
            ...statutory,
            maximumWeeklyHours: 37.5,
            weeklyHoursAveraging: "annual",
          });
        },
      },
    ],
  });

  it("starts from the statutory defaults, unconfigured", async () => {
    const fresh = await bootTwoTenantApp();
    try {
      const res = await fresh.app.request(path, { headers: as(fresh.a.admin) });
      expect(await res.json()).toEqual({
        policy: statutory,
        defaults: statutory,
        configured: false,
      });
    } finally {
      await fresh.db.close();
    }
  });

  it("rejects values outside the bounds, unknown fields and empty patches", async () => {
    for (const body of [
      {},
      { minimumDailyRestHours: 0 },
      { maximumDailyHours: 25 },
      { maximumWeeklyHours: 0.5 },
      { maximumWeeklyHours: 39.1 },
      { weeklyHoursAveraging: "monthly" },
      { maximumWeeklyHours: "40" },
      { weeklyRestHours: 36 },
    ]) {
      const res = await patch(body);
      expect(res.status, JSON.stringify(body)).toBe(422);
    }
  });

  it("refuses a daily maximum above the weekly one, on the merged policy", async () => {
    expect((await patch({ maximumWeeklyHours: 20 })).status).toBe(200);
    const res = await patch({ maximumDailyHours: 21 });
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({
      code: "INVALID_WORKING_TIME_POLICY",
    });
  });

  it("audits each change with the previous and new values only", async () => {
    const res = await patch({
      minimumDailyRestHours: 11,
      maximumDailyHours: 9,
      maximumWeeklyHours: 38.5,
      weeklyHoursAveraging: "annual",
    });
    expect(res.status).toBe(200);
    const [entry] = await withTenant(
      ctx.db.sql,
      { organizationId: ctx.a.orgId },
      (tx) => tx<{ actorId: string; metadata: unknown }[]>`
        SELECT actor_id AS "actorId", metadata FROM audit_log
        WHERE action = 'organization.working_time_updated'
        ORDER BY created_at DESC, id DESC LIMIT 1
      `,
    );
    expect(entry?.actorId).toBe(ctx.a.admin.id);
    expect(entry?.metadata).toEqual({
      changes: expect.arrayContaining([
        { field: "minimumDailyRestHours", previous: 12, value: 11 },
        { field: "maximumWeeklyHours", previous: 20, value: 38.5 },
        {
          field: "weeklyHoursAveraging",
          previous: "iso_week",
          value: "annual",
        },
      ]),
    });
    // An unchanged save writes no entry.
    const before = await ctx.db.sql`
      SELECT count(*)::int AS n FROM audit_log
      WHERE organization_id = ${ctx.a.orgId}
        AND action = 'organization.working_time_updated'`;
    expect((await patch({ maximumDailyHours: 9 })).status).toBe(200);
    const after = await ctx.db.sql`
      SELECT count(*)::int AS n FROM audit_log
      WHERE organization_id = ${ctx.a.orgId}
        AND action = 'organization.working_time_updated'`;
    expect(after[0]?.["n"]).toBe(before[0]?.["n"]);
  });

  it("refuses personal access tokens, even with the admin scope", async () => {
    const token = `lhr_${randomBytes(24).toString("hex")}`;
    await ctx.db.sql`
      INSERT INTO personal_access_tokens (organization_id, user_id, name, token_hash, prefix, scopes)
      VALUES (${ctx.a.orgId}, ${ctx.a.admin.id}, 'Policy test', ${TokenRepository.hashToken(token)}, 'lhr_test', '["read","write","admin"]'::jsonb)
    `;
    for (const method of ["GET", "PATCH"]) {
      const res = await ctx.app.request(path, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        ...(method === "PATCH"
          ? { body: JSON.stringify({ maximumDailyHours: 8 }) }
          : {}),
      });
      expect(res.status, method).toBe(403);
    }
  });
});
