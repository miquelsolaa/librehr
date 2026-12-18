import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { hashKioskPin } from "@librehr/core";
import { TimeCorrectionRepository, withTenant } from "@librehr/db";
import type { StoragePort } from "../src/ports/storage.js";
import type {
  MalwareScannerPort,
  MalwareScanResult,
} from "../src/ports/malware-scanner.js";
import {
  bootTwoTenantApp,
  type TwoTenantContext,
} from "./support/authz-matrix.js";
import { as } from "./support/fixture-app.js";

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

class CleanScanner implements MalwareScannerPort {
  readonly name = "clean";
  async scan(): Promise<MalwareScanResult> {
    return { infected: false };
  }
}

const ALL_EVENTS = [
  "employee.created",
  "employee.updated",
  "employee.terminated",
  "leave.requested",
  "leave.approved",
  "leave.rejected",
  "leave.cancelled",
  "time.clocked",
  "document.uploaded",
];
const PDF = Buffer.from("%PDF-1.7\n%fixture\n").toString("base64");
const PIN = "4826";

interface OutboxRow {
  organization_id: string;
  webhook_id: string;
  event: string;
  payload: Record<string, unknown>;
}

// ADM-006: every site of a subscribable event queues a delivery in the same
// transaction, once per enabled webhook subscribed to it, in its own tenant.
describe("webhook deliveries are queued with each event (ADM-006)", () => {
  let ctx: TwoTenantContext;
  const hooks = { all: "", disabled: "", leaveOnly: "", otherTenant: "" };

  const addHook = async (org: string, events: string[], enabled = true) => {
    const [row] = await ctx.db.sql<{ id: string }[]>`
      INSERT INTO webhooks (organization_id, name, url, secret, events, enabled)
      VALUES (${org}, 'Receiver', 'https://hooks.example.com/in', 's',
        ${ctx.db.sql.json(events)}, ${enabled}) RETURNING id`;
    return row!.id;
  };

  const outbox = () =>
    ctx.db.sql<OutboxRow[]>`
      SELECT organization_id, webhook_id, event, payload
      FROM webhook_delivery_outbox ORDER BY created_at, event`;

  /** Exactly one row, for the subscribed enabled webhook of tenant A. */
  const expectQueued = async (event: string, payload: object) => {
    expect(await outbox()).toEqual([
      {
        organization_id: ctx.a.orgId,
        webhook_id: hooks.all,
        event,
        payload,
      },
    ]);
  };

  const post = (
    who: keyof TwoTenantContext["a"] & string,
    path: string,
    body: object,
  ) =>
    ctx.app.request(`/v1${path}`, {
      method: "POST",
      headers: as(ctx.a[who as "admin"], true),
      body: JSON.stringify(body),
    });

  beforeAll(async () => {
    ctx = await bootTwoTenantApp({
      storagePort: new MemoryStorage(),
      malwareScanner: new CleanScanner(),
    });
    await ctx.db.sql`DELETE FROM webhooks`;
    hooks.all = await addHook(ctx.a.orgId, ALL_EVENTS);
    hooks.disabled = await addHook(ctx.a.orgId, ALL_EVENTS, false);
    hooks.leaveOnly = await addHook(ctx.a.orgId, ["leave.approved"]);
    hooks.otherTenant = await addHook(ctx.b.orgId, ALL_EVENTS);
    // Older code stored the events as a JSON-encoded string: still honoured.
    await ctx.db.sql`UPDATE webhooks SET events = to_jsonb(events::text)
      WHERE id = ${hooks.all}`;
    await ctx.db.sql`UPDATE employees SET pin_hash = ${await hashKioskPin(PIN)},
      pin_salt = NULL WHERE id = ${ctx.a.peer.employeeId}`;
  });

  afterAll(async () => {
    if (ctx) await ctx.db.close();
  });

  beforeEach(async () => {
    await ctx.db.sql`DELETE FROM webhook_delivery_outbox`;
  });

  describe("employees", () => {
    it("queues employee.created on create", async () => {
      const res = await post("admin", "/employees", {
        firstName: "Nova",
        lastName: "Persona",
        email: `nova-${randomUUID().slice(0, 8)}@fixture.invalid`,
        departmentId: ctx.ra.departmentId,
      });
      expect(res.status).toBe(201);
      const { id } = (await res.json()) as { id: string };
      await expectQueued("employee.created", { employeeId: id });
    });

    it("queues employee.created for each imported row", async () => {
      const email = `imp-${randomUUID().slice(0, 8)}@fixture.invalid`;
      const res = await post("admin", "/employees/import", {
        csvContent: `firstName,lastName,email,department\nImp,Row,${email},Fixture dept ${ctx.a.orgId.slice(0, 8)}`,
      });
      expect(res.status).toBe(200);
      const [emp] = await ctx.db.sql<{ id: string }[]>`
        SELECT id FROM employees WHERE email = ${email}`;
      await expectQueued("employee.created", { employeeId: emp!.id });
    });

    it("queues employee.updated on an HR edit and a self-service edit", async () => {
      const edit = await ctx.app.request(
        `/v1/employees/${ctx.a.peer.employeeId}`,
        {
          method: "PATCH",
          headers: as(ctx.a.admin, true),
          body: JSON.stringify({
            preferredName: "Ana",
            departmentId: ctx.ra.departmentId,
          }),
        },
      );
      expect(edit.status).toBe(200);
      await expectQueued("employee.updated", {
        employeeId: ctx.a.peer.employeeId,
      });
      await ctx.db.sql`DELETE FROM webhook_delivery_outbox`;
      const self = await ctx.app.request(
        `/v1/people/${ctx.a.report.employeeId}/self-service`,
        {
          method: "PATCH",
          headers: as(ctx.a.report, true),
          body: JSON.stringify({ phone: "+34 600 000 000" }),
        },
      );
      expect(self.status).toBe(200);
      await expectQueued("employee.updated", {
        employeeId: ctx.a.report.employeeId,
      });
    });

    it("queues employee.terminated with the date and never the reason", async () => {
      const created = await post("admin", "/employees", {
        firstName: "Leaving",
        lastName: "Soon",
        email: `leaving-${randomUUID().slice(0, 8)}@fixture.invalid`,
        departmentId: ctx.ra.departmentId,
      });
      const { id } = (await created.json()) as { id: string };
      await ctx.db.sql`DELETE FROM webhook_delivery_outbox`;
      const res = await post("admin", `/employees/${id}/terminate`, {
        terminationDate: "2031-01-31",
        terminationReason: "voluntary_resignation",
      });
      expect(res.status).toBe(200);
      await expectQueued("employee.terminated", {
        employeeId: id,
        terminationDate: "2031-01-31",
      });
    });

    it("queues nothing when the change is refused", async () => {
      const res = await post("report", "/employees", {
        firstName: "No",
        lastName: "Access",
        email: "no-access@fixture.invalid",
        departmentId: ctx.ra.departmentId,
      });
      expect(res.status).toBe(403);
      expect(await outbox()).toEqual([]);
    });
  });

  describe("leave", () => {
    it("queues leave.requested, then leave.approved for every subscriber", async () => {
      const res = await post("report", "/leave/requests", {
        leaveTypeId: ctx.ra.leaveTypeId,
        startDate: "2031-02-03",
        endDate: "2031-02-03",
        notes: "ZZ-PRIVATE-NOTE",
      });
      expect(res.status).toBe(201);
      const { id } = (await res.json()) as { id: string };
      const employeeId = ctx.a.report.employeeId;
      await expectQueued("leave.requested", { leaveRequestId: id, employeeId });
      await ctx.db.sql`DELETE FROM webhook_delivery_outbox`;

      const decided = await post("manager", `/leave/requests/${id}/decide`, {
        decision: "approve",
        reason: "ZZ-PRIVATE-REASON",
      });
      expect(decided.status).toBe(200);
      const rows = await outbox();
      expect(rows.map((r) => r.webhook_id).sort()).toEqual(
        [hooks.all, hooks.leaveOnly].sort(),
      );
      for (const row of rows) {
        expect(row).toMatchObject({
          event: "leave.approved",
          payload: { leaveRequestId: id, employeeId },
        });
      }
      expect(JSON.stringify(rows)).not.toContain("ZZ-PRIVATE");
    });

    it("queues leave.rejected on a rejection", async () => {
      const res = await post(
        "manager",
        `/leave/requests/${ctx.ra.leaveRequestId}/decide`,
        { decision: "reject", reason: "ZZ-PRIVATE-REASON" },
      );
      expect(res.status).toBe(200);
      await expectQueued("leave.rejected", {
        leaveRequestId: ctx.ra.leaveRequestId,
        employeeId: ctx.a.report.employeeId,
      });
    });
  });

  describe("time", () => {
    const clocked = async (source: string, employeeId: string) => {
      const [row] = await outbox();
      expect(row).toMatchObject({
        webhook_id: hooks.all,
        event: "time.clocked",
        payload: { employeeId, source },
      });
      expect(await outbox()).toHaveLength(1);
      return row!.payload;
    };

    it("queues time.clocked for a web punch", async () => {
      const res = await post("manager", "/time/clock", {
        eventType: "clock_in",
      });
      expect(res.status).toBe(201);
      const event = (await res.json()) as { id: string; occurredAt: string };
      expect(await clocked("web", ctx.a.manager.employeeId)).toEqual({
        timeEventId: event.id,
        employeeId: ctx.a.manager.employeeId,
        eventType: "clock_in",
        occurredAt: event.occurredAt,
        source: "web",
        correctsEventId: null,
      });
    });

    it("queues time.clocked for a kiosk punch", async () => {
      const res = await post("admin", "/time/kiosk/clock", {
        identifier: ctx.a.peer.email,
        pin: PIN,
        eventType: "clock_in",
      });
      expect(res.status).toBe(200);
      await clocked("kiosk", ctx.a.peer.employeeId);
    });

    it("queues time.clocked for an approved correction", async () => {
      const correction = await withTenant(
        ctx.db.sql,
        { organizationId: ctx.a.orgId },
        (tx) =>
          new TimeCorrectionRepository().create(tx, {
            employeeId: ctx.a.report.employeeId,
            proposedEventType: "clock_in",
            proposedOccurredAt: new Date("2026-03-04T08:00:00Z"),
            reason: "Forgot to clock in",
          }),
      );
      const res = await post(
        "manager",
        `/time/corrections/${correction.id}/decide`,
        { decision: "approve" },
      );
      expect(res.status).toBe(200);
      const payload = await clocked("manual", ctx.a.report.employeeId);
      expect(payload["occurredAt"]).toBe("2026-03-04T08:00:00.000Z");
    });
  });

  describe("documents", () => {
    const uploaded = async () => {
      const rows = await outbox();
      expect(rows.every((r) => r.event === "document.uploaded")).toBe(true);
      expect(rows.every((r) => r.webhook_id === hooks.all)).toBe(true);
      return rows.map((r) => r.payload);
    };

    it("queues document.uploaded for an upload and a new version", async () => {
      const res = await post("admin", "/documents", {
        employeeId: ctx.a.report.employeeId,
        title: "ZZ-PRIVATE-TITLE",
        category: "contracts",
        filename: "contract.pdf",
        mimeType: "application/pdf",
        fileDataBase64: PDF,
      });
      expect(res.status).toBe(201);
      const { id } = (await res.json()) as { id: string };
      const employeeId = ctx.a.report.employeeId;
      expect(await uploaded()).toEqual([
        { documentId: id, employeeId, version: 1 },
      ]);
      await ctx.db.sql`DELETE FROM webhook_delivery_outbox`;

      const version = await post("admin", `/documents/${id}/versions`, {
        filename: "v2.pdf",
        mimeType: "application/pdf",
        fileDataBase64: PDF,
      });
      expect(version.status).toBe(201);
      expect(await uploaded()).toEqual([
        { documentId: id, employeeId, version: 2 },
      ]);
    });

    it("queues document.uploaded for each stored bulk payslip", async () => {
      const user = ctx.a.report.email.split("@")[0];
      const res = await post("admin", "/documents/payslips/bulk", {
        files: [{ filename: `${user}_2031-01.pdf`, fileDataBase64: PDF }],
      });
      expect(res.status).toBe(200);
      const [payload] = await uploaded();
      expect(payload).toMatchObject({
        employeeId: ctx.a.report.employeeId,
        version: 1,
      });
    });

    it("queues document.uploaded for a saved template render", async () => {
      const res = await post(
        "admin",
        `/documents/templates/${ctx.ra.documentTemplateId}/render`,
        { employeeId: ctx.a.report.employeeId, saveAsDocument: true },
      );
      expect(res.status).toBe(200);
      const { documentId } = (await res.json()) as { documentId: string };
      expect(await uploaded()).toEqual([
        { documentId, employeeId: ctx.a.report.employeeId, version: 1 },
      ]);
    });
  });

  it("never queues for a disabled webhook or another tenant's webhook", async () => {
    const res = await post("admin", "/time/clock", { eventType: "clock_in" });
    expect(res.status).toBe(201);
    const ids = (await outbox()).map((r) => r.webhook_id);
    expect(ids).toEqual([hooks.all]);
    expect(ids).not.toContain(hooks.disabled);
    expect(ids).not.toContain(hooks.otherTenant);
  });
});
