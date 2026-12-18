import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FixturePerson } from "@librehr/testing";
import {
  bootTwoTenantApp,
  describeEndpoint,
  PERSONAS,
  type TwoTenantContext,
} from "./support/authz-matrix.js";
import { as } from "./support/fixture-app.js";

const CALENDAR_READERS = PERSONAS.filter((p) => p !== "auditor");

// LEA-009 (finding 92): a per-user secret calendar URL that calendar apps
// can subscribe to. Scoped like the absence calendar, revocable, audited,
// stored hashed, and every absence reads "Away".
describe("calendar subscription URLs", () => {
  let ctx: TwoTenantContext;
  const get = () => ctx;

  const subscribe = async (who: FixturePerson): Promise<string> => {
    const res = await ctx.app.request("/v1/calendar/subscription", {
      method: "POST",
      headers: as(who, true),
    });
    expect(res.status).toBe(201);
    return ((await res.json()) as { path: string }).path;
  };
  const fetchFeed = (path: string) => ctx.app.request(path);

  beforeAll(async () => {
    ctx = await bootTwoTenantApp();
    // An approved absence today in each tenant, of a type named so that it
    // must never reach a subscription feed.
    for (const [tenant, res] of [
      [ctx.a, ctx.ra],
      [ctx.b, ctx.rb],
    ] as const) {
      await ctx.db.sql`
        UPDATE leave_types SET name = 'Sick leave ZZ' WHERE id = ${res.leaveTypeId}`;
      await ctx.db.sql`
        INSERT INTO leave_requests
          (organization_id, employee_id, leave_type_id, start_date, end_date,
           working_days, status)
        VALUES (${tenant.orgId}, ${tenant.report.employeeId}, ${res.leaveTypeId},
          (now() AT TIME ZONE 'Europe/Madrid')::date,
          (now() AT TIME ZONE 'Europe/Madrid')::date, 1, 'approved')`;
    }
  }, 60000);

  afterAll(async () => {
    if (ctx) await ctx.db.close();
  });

  describeEndpoint(get, {
    method: "GET",
    route: "/v1/calendar/subscription",
    path: () => "/v1/calendar/subscription",
    allow: CALENDAR_READERS,
    deny: ["auditor"],
    success: {
      status: 200,
      assert: (body) => {
        expect(body).toHaveProperty("active");
        expect(JSON.stringify(body)).not.toContain("lhrcal_");
      },
    },
    crossTenant: [
      {
        label: "ignores another tenant's user id",
        request: (c) => ({
          path: `/v1/calendar/subscription?userId=${c.b.admin.id}`,
        }),
        expect: 200,
      },
    ],
  });

  describeEndpoint(get, {
    method: "POST",
    route: "/v1/calendar/subscription",
    path: () => "/v1/calendar/subscription",
    allow: CALENDAR_READERS,
    deny: ["auditor"],
    success: {
      status: 201,
      assert: (body) => {
        expect((body as { path: string }).path).toMatch(
          /^\/v1\/calendar\/subscription\/lhrcal_[\w-]{43}\.ics$/,
        );
      },
    },
    crossTenant: [
      {
        label: "a body naming another tenant's user is ignored",
        request: (c) => ({ body: { userId: c.b.admin.id } }),
        expect: 201,
        verify: async (c) => {
          const rows = await c.db.sql`
            SELECT 1 FROM calendar_feed_tokens
            WHERE organization_id = ${c.b.orgId}`;
          expect(rows).toHaveLength(0);
        },
      },
    ],
  });

  describe("GET /v1/calendar/subscription/:file", () => {
    it("serves the owner's calendar without a session, every absence as Away", async () => {
      const path = await subscribe(ctx.a.admin);
      const res = await fetchFeed(path);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toContain("text/calendar");
      const ics = await res.text();
      // The admin sees leave types on the calendar page, never in a feed.
      expect(ics).toContain("Fixture report - Away");
      expect(ics).not.toContain("Sick leave");
      // Tenant B's absences are not there.
      expect(ics.match(/BEGIN:VEVENT/g)).toHaveLength(1);
    });

    it("stores only the hash and audits creation, replacement and revocation", async () => {
      // Start clean: the matrix above already subscribed every reader.
      await ctx.db
        .sql`DELETE FROM calendar_feed_tokens WHERE user_id = ${ctx.a.manager.id}`;
      const [{ since } = { since: new Date() }] = await ctx.db.sql<
        { since: Date }[]
      >`SELECT clock_timestamp() AS since`;
      const first = await subscribe(ctx.a.manager);
      const second = await subscribe(ctx.a.manager);
      expect((await fetchFeed(first)).status).toBe(404);
      expect((await fetchFeed(second)).status).toBe(200);

      const token = second
        .split("/")
        .at(-1)!
        .replace(/\.ics$/, "");
      const rows = await ctx.db.sql<{ tokenHash: string }[]>`
        SELECT token_hash AS "tokenHash" FROM calendar_feed_tokens
        WHERE user_id = ${ctx.a.manager.id}`;
      expect(rows).toEqual([
        { tokenHash: createHash("sha256").update(token).digest("hex") },
      ]);

      const status = await ctx.app.request("/v1/calendar/subscription", {
        headers: as(ctx.a.manager),
      });
      expect(await status.json()).toMatchObject({ active: true });

      const revoked = await ctx.app.request("/v1/calendar/subscription", {
        method: "DELETE",
        headers: as(ctx.a.manager, true),
      });
      expect(revoked.status).toBe(200);
      expect((await fetchFeed(second)).status).toBe(404);

      const audit = await ctx.db.sql<
        { action: string; replaced: string | null }[]
      >`
        SELECT action, metadata->>'replacedPrevious' AS replaced
        FROM audit_log
        WHERE actor_id = ${ctx.a.manager.id}
          AND action LIKE 'calendar.subscription.%'
          AND created_at >= ${since}
        ORDER BY created_at, id`;
      expect(audit).toEqual([
        { action: "calendar.subscription.create", replaced: "false" },
        { action: "calendar.subscription.create", replaced: "true" },
        { action: "calendar.subscription.revoke", replaced: null },
      ]);
      expect(JSON.stringify(audit)).not.toContain(token);
    });

    it("refuses malformed and unknown tokens alike", async () => {
      expect(
        (await fetchFeed("/v1/calendar/subscription/nope.ics")).status,
      ).toBe(404);
      const unknown = `lhrcal_${"A".repeat(43)}.ics`;
      expect(
        (await fetchFeed(`/v1/calendar/subscription/${unknown}`)).status,
      ).toBe(404);
    });

    it("stops serving an owner who lost calendar access or must enrol 2FA", async () => {
      const path = await subscribe(ctx.a.peer);
      expect((await fetchFeed(path)).status).toBe(200);

      await ctx.db.sql`UPDATE memberships SET role = 'auditor',
          access_expires_at = now() + interval '1 day'
        WHERE user_id = ${ctx.a.peer.id} AND organization_id = ${ctx.a.orgId}`;
      expect((await fetchFeed(path)).status).toBe(404);
      await ctx.db.sql`UPDATE memberships SET role = 'employee',
          access_expires_at = NULL
        WHERE user_id = ${ctx.a.peer.id} AND organization_id = ${ctx.a.orgId}`;
      expect((await fetchFeed(path)).status).toBe(200);

      await ctx.db.sql`UPDATE organizations SET require_two_factor = true
        WHERE id = ${ctx.a.orgId}`;
      expect((await fetchFeed(path)).status).toBe(404);
      await ctx.db.sql`UPDATE organizations SET require_two_factor = false
        WHERE id = ${ctx.a.orgId}`;

      await ctx.db
        .sql`UPDATE memberships SET access_expires_at = now() - interval '1 minute'
        WHERE user_id = ${ctx.a.peer.id} AND organization_id = ${ctx.a.orgId}`;
      expect((await fetchFeed(path)).status).toBe(404);
      await ctx.db.sql`UPDATE memberships SET access_expires_at = NULL
        WHERE user_id = ${ctx.a.peer.id} AND organization_id = ${ctx.a.orgId}`;
    });
  });

  describe("DELETE /v1/calendar/subscription", () => {
    it("requires a session", async () => {
      const res = await ctx.app.request("/v1/calendar/subscription", {
        method: "DELETE",
      });
      expect(res.status).toBe(401);
    });

    it("revokes only the caller's own URL, never another tenant's", async () => {
      const pathB = await subscribe(ctx.b.admin);
      await subscribe(ctx.a.admin);
      const res = await ctx.app.request("/v1/calendar/subscription", {
        method: "DELETE",
        headers: as(ctx.a.admin, true),
      });
      expect(res.status).toBe(200);
      expect((await fetchFeed(pathB)).status).toBe(200);
      const again = await ctx.app.request("/v1/calendar/subscription", {
        method: "DELETE",
        headers: as(ctx.a.admin, true),
      });
      expect(again.status).toBe(404);
    });

    it("lets a role without calendar access revoke its old URL", async () => {
      const res = await ctx.app.request("/v1/calendar/subscription", {
        method: "DELETE",
        headers: as(ctx.a.auditor, true),
      });
      // Nothing to revoke, but the role is not refused.
      expect(res.status).toBe(404);
      expect(((await res.json()) as { code: string }).code).toBe(
        "SUBSCRIPTION_NOT_FOUND",
      );
    });
  });
});
