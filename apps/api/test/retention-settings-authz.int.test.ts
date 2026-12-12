import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  RetentionSettingsSchema,
  type RetentionSettingsPatch,
} from "@librehr/contracts";
import { TokenRepository, withTenant } from "@librehr/db";
import {
  bootTwoTenantApp,
  describeEndpoint,
  type TwoTenantContext,
} from "./support/authz-matrix.js";
import { as } from "./support/fixture-app.js";

const path = "/v1/settings/retention";
const denied = ["manager", "report", "peer", "auditor"] as const;
const update = (retentionDays: number): RetentionSettingsPatch => ({
  periods: [{ category: "time_records", retentionDays }],
});

describe("retention settings (ADM-005)", () => {
  let ctx: TwoTenantContext;

  beforeAll(async () => {
    ctx = await bootTwoTenantApp();
    for (const [org, eligible] of [
      [ctx.a, 15],
      [ctx.b, 72],
    ] as const) {
      await withTenant(
        ctx.db.sql,
        { organizationId: org.orgId },
        (tx) => tx`
        INSERT INTO audit_log (organization_id, action, resource_type, metadata)
        VALUES (${org.orgId}, 'retention.run', 'organization', ${ctx.db.sql.json(
          {
            runDate: "2026-03-02",
            categories: {
              time_records: {
                cutoffDate: "2022-03-02",
                eligible,
                retentionDays: 1461,
                extra: "unrelated audit metadata",
              },
            },
          },
        )})
      `,
      );
    }
    await ctx.db.sql`
      INSERT INTO retention_policies (organization_id, category, retention_days)
      VALUES (${ctx.b.orgId}, 'time_records', 1600)
    `;
  });

  afterAll(async () => {
    await ctx?.db.close();
  });

  const patch = (body: RetentionSettingsPatch) =>
    ctx.app.request(path, {
      method: "PATCH",
      headers: as(ctx.a.admin, true),
      body: JSON.stringify(body),
    });

  describeEndpoint(() => ctx, {
    method: "GET",
    route: "/v1/settings/retention",
    path: () => path,
    allow: ["admin"],
    deny: denied,
    success: {
      status: 200,
      assert: (body) => {
        const settings = RetentionSettingsSchema.parse(body);
        expect(settings.policies).toContainEqual({
          category: "time_records",
          defaultDays: 1461,
          legalMinimumDays: 1461,
          retentionDays: 1461,
          enforcementEnabled: false,
        });
        expect(settings.lastRun?.categories.time_records).toEqual({
          cutoffDate: "2022-03-02",
          eligible: 15,
          retentionDays: 1461,
          affected: 0,
        });
        expect(JSON.stringify(body)).not.toContain("unrelated audit metadata");
      },
    },
    crossTenant: [
      {
        label: "omits other tenant policies and figures",
        request: () => ({}),
        expect: 200,
      },
    ],
  });

  describeEndpoint(() => ctx, {
    method: "PATCH",
    route: "/v1/settings/retention",
    path: () => path,
    validBody: () => update(1500),
    invalidBody: () => update(1460),
    malformedJson: true,
    allow: ["admin"],
    deny: denied,
    success: {
      status: 200,
      assert: (body) => {
        const settings = RetentionSettingsSchema.parse(body);
        expect(settings.policies).toContainEqual(
          expect.objectContaining({
            category: "time_records",
            retentionDays: 1500,
            enforcementEnabled: false,
          }),
        );
      },
    },
    crossTenant: [
      {
        label: "updates only the caller's policy",
        request: () => ({ body: update(1500) }),
        expect: 200,
        verify: async (c) => {
          const other = await c.app.request(path, { headers: as(c.b.admin) });
          const settings = RetentionSettingsSchema.parse(await other.json());
          expect(
            settings.policies.find(
              (policy) => policy.category === "time_records",
            )?.retentionDays,
          ).toBe(1600);
          expect(settings.lastRun?.categories.time_records?.eligible).toBe(72);
        },
      },
    ],
  });

  it("uses 422 for a period below the floor", async () => {
    const res = await patch(update(1460));
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({
      code: "INVALID_RETENTION_PERIOD",
    });
  });

  it("rejects an administrator's personal access token", async () => {
    const token = `lhr_${randomBytes(24).toString("hex")}`;
    await ctx.db.sql`
      INSERT INTO personal_access_tokens (organization_id, user_id, name, token_hash, prefix, scopes)
      VALUES (${ctx.a.orgId}, ${ctx.a.admin.id}, 'Settings test', ${TokenRepository.hashToken(token)}, 'lhr_test', '["admin"]'::jsonb)
    `;
    const res = await ctx.app.request(path, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(403);
  });

  it("audits real changes without duplicating an identical update", async () => {
    const events = () => ctx.db.sql<{ metadata: unknown }[]>`
      SELECT metadata FROM audit_log
      WHERE organization_id = ${ctx.a.orgId} AND action = 'organization.retention_updated'
      ORDER BY created_at DESC
    `;
    const before = (await events()).length;
    expect((await patch(update(1550))).status).toBe(200);
    expect((await patch(update(1550))).status).toBe(200);
    const entries = await events();
    expect(entries).toHaveLength(before + 1);
    expect(entries[0]?.metadata).toEqual({
      changes: [
        { category: "time_records", previousDays: 1500, retentionDays: 1550 },
      ],
    });
  });

  it("rejects editing an enforced policy and rolls back the full request", async () => {
    await ctx.db.sql`
      UPDATE retention_policies SET enforcement_enabled = true
      WHERE category = 'time_records' AND organization_id = ${ctx.a.orgId}
    `;
    const res = await patch({
      periods: [
        { category: "invitations", retentionDays: 99 },
        { category: "time_records", retentionDays: 1560 },
      ],
    });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({
      code: "RETENTION_POLICY_ENFORCED",
    });
    const policies = await ctx.db.sql<
      { category: string; retentionDays: number; enabled: boolean }[]
    >`
      SELECT category, retention_days AS "retentionDays", enforcement_enabled AS enabled
      FROM retention_policies WHERE organization_id = ${ctx.a.orgId}
    `;
    expect(policies).toEqual([
      { category: "time_records", retentionDays: 1550, enabled: true },
    ]);
  });
});
