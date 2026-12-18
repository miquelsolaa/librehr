import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { LeaveRepository, withTenant } from "@librehr/db";
import { insertWebhookFixture } from "@librehr/db/test-support/webhook-fixtures";
import type { FixturePerson } from "@librehr/testing";
import {
  bootTwoTenantApp,
  type TwoTenantContext,
} from "./support/authz-matrix.js";
import { as } from "./support/fixture-app.js";

interface OutboxRow {
  organization_id: string;
  webhook_id: string;
  event: string;
  payload: Record<string, unknown>;
}

// ADM-006: cancelling or withdrawing a leave request queues leave.cancelled
// in the same transaction, once per enabled webhook subscribed to it, in the
// request's own tenant. A refused cancel queues nothing.
describe("leave.cancelled webhook deliveries (ADM-006, LEA-004)", () => {
  let ctx: TwoTenantContext;
  const hooks = { cancelled: "", approvedOnly: "", disabled: "", b: "" };
  const leave = new LeaveRepository();
  let day = 0;

  /** A request on its own future day, so seeded requests never overlap. */
  const seed = (
    org: "a" | "b",
    who: FixturePerson,
    status: "pending" | "approved",
  ) => {
    day += 1;
    const date = `2032-01-${String(day).padStart(2, "0")}`;
    const fixture = ctx[org];
    const leaveTypeId = (org === "a" ? ctx.ra : ctx.rb).leaveTypeId;
    return withTenant(
      ctx.db.sql,
      { organizationId: fixture.orgId },
      async (tx) => {
        const req = await leave.createLeaveRequest(tx, {
          employeeId: who.employeeId,
          leaveTypeId,
          startDate: date,
          endDate: date,
          workingDays: 1,
        });
        if (status === "approved")
          await leave.approveLeaveRequest(
            tx,
            req.id,
            fixture.manager.employeeId,
          );
        return req.id;
      },
    );
  };

  const cancel = (who: FixturePerson | null, id: string) =>
    ctx.app.request(`/v1/leave/requests/${id}/cancel`, {
      method: "POST",
      headers: who ? as(who, true) : { "Content-Type": "application/json" },
    });

  const outbox = () =>
    ctx.db.sql<OutboxRow[]>`
      SELECT organization_id, webhook_id, event, payload
      FROM webhook_delivery_outbox ORDER BY created_at, event`;

  const expectCancelled = async (id: string, employeeId: string) => {
    expect(await outbox()).toEqual([
      {
        organization_id: ctx.a.orgId,
        webhook_id: hooks.cancelled,
        event: "leave.cancelled",
        payload: { leaveRequestId: id, employeeId },
      },
    ]);
  };

  beforeAll(async () => {
    ctx = await bootTwoTenantApp();
    await ctx.db.sql`DELETE FROM webhooks`;
    const add = async (org: string, events: string[], enabled = true) =>
      (
        await insertWebhookFixture(ctx.db.sql, {
          organizationId: org,
          events,
          enabled,
        })
      ).id;
    hooks.cancelled = await add(ctx.a.orgId, ["leave.cancelled"]);
    hooks.approvedOnly = await add(ctx.a.orgId, ["leave.approved"]);
    hooks.disabled = await add(ctx.a.orgId, ["leave.cancelled"], false);
    hooks.b = await add(ctx.b.orgId, ["leave.cancelled"]);
  });

  afterAll(async () => {
    if (ctx) await ctx.db.close();
  });

  beforeEach(async () => {
    await ctx.db.sql`DELETE FROM webhook_delivery_outbox`;
  });

  it("queues leave.cancelled when the employee withdraws a pending request", async () => {
    const id = await seed("a", ctx.a.report, "pending");
    const res = await cancel(ctx.a.report, id);
    expect(res.status, await res.clone().text()).toBe(200);
    await expectCancelled(id, ctx.a.report.employeeId);
  });

  it("queues leave.cancelled when the employee cancels approved future leave", async () => {
    const id = await seed("a", ctx.a.report, "approved");
    const res = await cancel(ctx.a.report, id);
    expect(res.status, await res.clone().text()).toBe(200);
    await expectCancelled(id, ctx.a.report.employeeId);
  });

  it("queues leave.cancelled when an approver cancels someone's leave", async () => {
    const id = await seed("a", ctx.a.report, "approved");
    const res = await cancel(ctx.a.admin, id);
    expect(res.status, await res.clone().text()).toBe(200);
    await expectCancelled(id, ctx.a.report.employeeId);
  });

  it("carries ids only: no leave type, dates, notes or names", async () => {
    const id = await seed("a", ctx.a.report, "pending");
    await ctx.db.sql`UPDATE leave_requests SET notes = 'ZZ-PRIVATE-NOTE'
      WHERE id = ${id}`;
    expect((await cancel(ctx.a.report, id)).status).toBe(200);
    const text = JSON.stringify(await outbox());
    expect(text).not.toContain("ZZ-PRIVATE");
    expect(text).not.toContain(ctx.ra.leaveTypeId);
    expect(text).not.toContain("2032-");
  });

  it("queues nothing when the cancel is refused", async () => {
    const id = await seed("a", ctx.a.report, "pending");
    // Not the owner and not an organization-wide approver.
    expect((await cancel(ctx.a.peer, id)).status).toBe(403);
    // Not signed in.
    expect((await cancel(null, id)).status).toBe(401);
    expect(await outbox()).toEqual([]);
    // Already cancelled: the second cancel is a conflict.
    expect((await cancel(ctx.a.report, id)).status).toBe(200);
    await ctx.db.sql`DELETE FROM webhook_delivery_outbox`;
    expect((await cancel(ctx.a.report, id)).status).toBe(409);
    expect(await outbox()).toEqual([]);
  });

  it("queues nothing on a decision, and nothing for unsubscribed or disabled webhooks", async () => {
    const id = await seed("a", ctx.a.report, "pending");
    const res = await ctx.app.request(`/v1/leave/requests/${id}/decide`, {
      method: "POST",
      headers: as(ctx.a.manager, true),
      body: JSON.stringify({ decision: "reject", reason: "Busy week" }),
    });
    expect(res.status, await res.clone().text()).toBe(200);
    expect((await outbox()).map((r) => r.event)).not.toContain(
      "leave.cancelled",
    );
    await ctx.db.sql`DELETE FROM webhook_delivery_outbox`;

    const other = await seed("a", ctx.a.report, "approved");
    expect((await cancel(ctx.a.report, other)).status).toBe(200);
    const ids = (await outbox()).map((r) => r.webhook_id);
    expect(ids).not.toContain(hooks.approvedOnly);
    expect(ids).not.toContain(hooks.disabled);
  });

  it("keeps tenants apart", async () => {
    // Tenant A's admin cannot reach tenant B's request.
    const bId = await seed("b", ctx.b.report, "pending");
    expect((await cancel(ctx.a.admin, bId)).status).toBe(404);
    expect(await outbox()).toEqual([]);
    const [row] = await ctx.db.sql<{ status: string }[]>`
      SELECT status FROM leave_requests WHERE id = ${bId}`;
    expect(row?.status).toBe("pending");

    // A cancel in tenant B reaches only tenant B's webhook.
    expect((await cancel(ctx.b.report, bId)).status).toBe(200);
    expect(await outbox()).toEqual([
      {
        organization_id: ctx.b.orgId,
        webhook_id: hooks.b,
        event: "leave.cancelled",
        payload: { leaveRequestId: bId, employeeId: ctx.b.report.employeeId },
      },
    ]);
  });
});
