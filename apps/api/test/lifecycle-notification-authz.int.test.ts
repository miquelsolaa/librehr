import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  ChecklistRepository,
  NotificationRepository,
  withTenant,
} from "@librehr/db";
import {
  bootTwoTenantApp,
  describeEndpoint,
  expectNoLeak,
  PERSONAS,
  tenantMarkers,
  type TwoTenantContext,
} from "./support/authz-matrix.js";
import { as } from "./support/fixture-app.js";

describe("checklist and notification authorization matrices", () => {
  let ctx: TwoTenantContext;
  let tasks: { a: string; b: string };
  let reportInstance: string;
  let notices: Record<string, string>;
  let foreignNotice: string;
  const get = () => ctx;

  beforeAll(async () => {
    ctx = await bootTwoTenantApp();
    const checklists = new ChecklistRepository();
    async function seedTask(tenant: "a" | "b") {
      const org = ctx[tenant];
      return withTenant(
        ctx.db.sql,
        { organizationId: org.orgId },
        async (tx) => {
          const instance = await checklists.instantiateChecklist(tx, {
            employeeId: org.report.employeeId,
            type: "offboarding",
            title: `Sample checklist ${org.orgId}`,
            baseDate: "2030-01-02",
            tasks: [
              {
                title: "Return equipment",
                assignedRole: "employee",
                dueDate: "2030-01-02",
              },
            ],
          });
          const [task] = await tx<{ id: string }[]>`
          SELECT id FROM checklist_tasks WHERE instance_id = ${instance.id}
        `;
          if (!task) throw new Error("Missing checklist task fixture");
          return { instance: instance.id, task: task.id };
        },
      );
    }
    const a = await seedTask("a");
    const b = await seedTask("b");
    reportInstance = a.instance;
    tasks = { a: a.task, b: b.task };
    const notifications = new NotificationRepository();
    notices = await withTenant(
      ctx.db.sql,
      { organizationId: ctx.a.orgId },
      async (tx) => {
        const ids: Record<string, string> = {};
        for (const persona of PERSONAS) {
          const userId = ctx.a[persona].id;
          ids[userId] = (
            await notifications.create(tx, {
              userId,
              title: `Sample notice ${userId}`,
              body: "Synthetic body",
              category: "system",
            })
          ).id;
        }
        return ids;
      },
    );
    foreignNotice = (
      await withTenant(ctx.db.sql, { organizationId: ctx.b.orgId }, (tx) =>
        notifications.create(tx, {
          userId: ctx.b.report.id,
          title: `Sample notice ${ctx.b.orgId}`,
          body: "Synthetic body",
          category: "system",
        }),
      )
    ).id;
  });

  afterAll(async () => {
    if (ctx) await ctx.db.close();
  });

  async function foreignChecklistUntouched(c: TwoTenantContext) {
    const rows = await c.db
      .sql`SELECT id FROM checklist_instances WHERE organization_id = ${c.b.orgId}`;
    expect(rows).toHaveLength(1);
  }

  describeEndpoint(get, {
    method: "GET",
    route: "/v1/checklists/instances",
    path: (c) => `/v1/checklists/instances?employeeId=${c.a.report.employeeId}`,
    allow: ["admin", "manager", "report"],
    deny: ["peer", "auditor"],
    success: {
      status: 200,
      assert: (body, c) =>
        expect(body).toEqual([
          expect.objectContaining({
            id: reportInstance,
            employeeId: c.a.report.employeeId,
            type: "offboarding",
          }),
        ]),
    },
    crossTenant: [
      {
        label: "manager filtering for an employee in another organization",
        as: "manager",
        request: (c) => ({
          path: `/v1/checklists/instances?employeeId=${c.b.report.employeeId}`,
        }),
      },
      {
        label: "unfiltered checklist list omits the other organization",
        request: () => ({ path: "/v1/checklists/instances" }),
        expect: 200,
      },
    ],
  });

  it("returns an empty result when the admin filters for a foreign employee", async () => {
    const response = await ctx.app.request(
      `/v1/checklists/instances?employeeId=${ctx.b.report.employeeId}`,
      { headers: as(ctx.a.admin) },
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual([]);
  });

  const baseDate = "2030-02-01";
  describeEndpoint(get, {
    method: "POST",
    route: "/v1/checklists/instances",
    path: () => "/v1/checklists/instances",
    allow: ["admin", "manager"],
    deny: ["report", "peer", "auditor"],
    validBody: (c) => ({
      templateId: c.ra.checklistTemplateId,
      employeeId: c.a.report.employeeId,
      baseDate,
    }),
    invalidBody: () => ({ baseDate: "invalid" }),
    malformedJson: true,
    success: {
      status: 201,
      assert: (body, c) =>
        expect(body).toMatchObject({
          templateId: c.ra.checklistTemplateId,
          employeeId: c.a.report.employeeId,
          baseDate,
          totalTasks: 1,
        }),
    },
    crossTenant: [
      {
        label: "assign to a foreign employee",
        request: (c) => ({
          body: {
            templateId: c.ra.checklistTemplateId,
            employeeId: c.b.report.employeeId,
            baseDate,
          },
        }),
        verify: foreignChecklistUntouched,
      },
      {
        label: "assign a foreign template to a local employee",
        request: (c) => ({
          body: {
            templateId: c.rb.checklistTemplateId,
            employeeId: c.a.report.employeeId,
            baseDate,
          },
        }),
        verify: foreignChecklistUntouched,
      },
    ],
  });

  describeEndpoint(get, {
    method: "PATCH",
    route: "/v1/checklists/tasks/:id",
    path: () => `/v1/checklists/tasks/${tasks.a}`,
    allow: ["admin", "report"],
    deny: ["manager", "peer", "auditor"],
    validBody: () => ({ isCompleted: true }),
    invalidBody: () => ({ isCompleted: "yes" }),
    malformedJson: true,
    success: {
      status: 200,
      assert: (body) =>
        expect(body).toMatchObject({ id: tasks.a, isCompleted: true }),
    },
    crossTenant: [
      {
        label: "staff task of another organization",
        request: () => ({ path: `/v1/checklists/tasks/${tasks.b}` }),
        verify: async (c) => {
          const rows = await c.db
            .sql`SELECT is_completed FROM checklist_tasks WHERE id = ${tasks.b}`;
          expect(rows).toEqual([{ is_completed: false }]);
        },
      },
    ],
  });

  describeEndpoint(get, {
    method: "GET",
    route: "/v1/notifications",
    path: () => "/v1/notifications?limit=20",
    allow: PERSONAS,
    deny: [],
    success: {
      status: 200,
      assert: (body, _c, who) =>
        expect(body).toMatchObject({
          items: [
            expect.objectContaining({ id: notices[who.id], read: false }),
          ],
          unreadCount: 1,
        }),
    },
    crossTenant: [
      {
        label: "list omits the other organization's notifications",
        request: () => ({}),
        expect: 200,
      },
    ],
  });

  async function unread(id: string) {
    const rows = await ctx.db
      .sql`SELECT read FROM notifications WHERE id = ${id}`;
    expect(rows).toEqual([{ read: false }]);
  }

  describe("PATCH /v1/notifications/:id/read", () => {
    const notificationPath = (id: string) => `/v1/notifications/${id}/read`;

    it("requires authentication and preserves the notification", async () => {
      const id = notices[ctx.a.report.id]!;
      const response = await ctx.app.request(notificationPath(id), {
        method: "PATCH",
      });
      expect(response.status).toBe(401);
      await unread(id);
    });

    it.each(["admin", "manager", "peer", "auditor"] as const)(
      "returns 404 to a non-recipient (%s)",
      async (persona) => {
        const id = notices[ctx.a.report.id]!;
        const response = await ctx.app.request(notificationPath(id), {
          method: "PATCH",
          headers: as(ctx.a[persona]),
        });
        expect(response.status).toBe(404);
        await unread(id);
      },
    );

    it("returns 404 to a different tenant and preserves the notification", async () => {
      const response = await ctx.app.request(notificationPath(foreignNotice), {
        method: "PATCH",
        headers: as(ctx.a.admin),
      });
      expect(response.status).toBe(404);
      expectNoLeak(
        await response.text(),
        tenantMarkers(ctx.b, ctx.rb),
        notificationPath(foreignNotice),
      );
      await unread(foreignNotice);
    });

    it("lets the recipient mark only their own notice", async () => {
      const id = notices[ctx.a.report.id]!;
      const response = await ctx.app.request(notificationPath(id), {
        method: "PATCH",
        headers: as(ctx.a.report),
      });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ success: true, id });
      const rows = await ctx.db
        .sql`SELECT read FROM notifications WHERE id = ${id}`;
      expect(rows).toEqual([{ read: true }]);
      await unread(notices[ctx.a.peer.id]!);
      await unread(foreignNotice);
    });
  });

  describeEndpoint(get, {
    method: "POST",
    route: "/v1/notifications/read-all",
    path: () => "/v1/notifications/read-all",
    allow: PERSONAS,
    deny: [],
    success: {
      status: 200,
      assert: (body, c, who) =>
        expect(body).toEqual({
          success: true,
          count: who.id === c.a.report.id ? 0 : 1,
        }),
    },
    crossTenant: [
      {
        label: "read-all leaves a foreign recipient's notification unread",
        request: () => ({}),
        expect: 200,
        verify: () => unread(foreignNotice),
      },
    ],
  });
});
