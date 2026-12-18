import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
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

const PDF = Buffer.from("%PDF-1.7\n%fixture\n").toString("base64");

type Persona = "admin" | "manager" | "report" | "peer";

// ADM-006 follow-ups: employee.updated for employment history, memberships
// and kiosk badges; and a change the API refuses queues nothing.
describe("webhook deliveries: more employee changes, refused changes (ADM-006)", () => {
  let ctx: TwoTenantContext;
  let hookId = "";
  let secondDepartmentId = "";

  const outbox = () =>
    ctx.db.sql<{ webhook_id: string; event: string; payload: object }[]>`
      SELECT webhook_id, event, payload FROM webhook_delivery_outbox
      ORDER BY created_at`;

  const call = (who: Persona, method: string, path: string, body?: object) =>
    ctx.app.request(`/v1${path}`, {
      method,
      headers: as(ctx.a[who], true),
      ...(body ? { body: JSON.stringify(body) } : {}),
    });

  const expectUpdated = async (employeeId: string) => {
    expect(await outbox()).toEqual([
      {
        webhook_id: hookId,
        event: "employee.updated",
        payload: { employeeId },
      },
    ]);
  };

  beforeAll(async () => {
    ctx = await bootTwoTenantApp({
      storagePort: new MemoryStorage(),
      malwareScanner: new CleanScanner(),
    });
    await ctx.db.sql`DELETE FROM webhooks`;
    const [hook] = await ctx.db.sql<{ id: string }[]>`
      INSERT INTO webhooks (organization_id, name, url, secret, events)
      VALUES (${ctx.a.orgId}, 'Receiver', 'https://hooks.example.com/in', 's',
        ${ctx.db.sql.json([
          "employee.updated",
          "leave.requested",
          "leave.approved",
          "leave.rejected",
          "time.clocked",
          "document.uploaded",
        ])}) RETURNING id`;
    hookId = hook!.id;
    const [dept] = await ctx.db.sql<{ id: string }[]>`
      INSERT INTO departments (organization_id, name)
      VALUES (${ctx.a.orgId}, 'Second fixture dept') RETURNING id`;
    secondDepartmentId = dept!.id;
  });

  afterAll(async () => {
    if (ctx) await ctx.db.close();
  });

  beforeEach(async () => {
    await ctx.db.sql`DELETE FROM webhook_delivery_outbox`;
  });

  describe("employee.updated", () => {
    it("is queued for a new employment period, with the id only", async () => {
      const employeeId = ctx.a.peer.employeeId;
      const res = await call(
        "admin",
        "POST",
        `/employees/${employeeId}/employment-history`,
        {
          jobTitle: "ZZ-PRIVATE-TITLE",
          employmentType: "full_time",
          startDate: "2031-01-01",
        },
      );
      expect(res.status).toBe(201);
      await expectUpdated(employeeId);
      expect(JSON.stringify(await outbox())).not.toContain("ZZ-PRIVATE");
    });

    it("is queued when a department membership is added and ended", async () => {
      const employeeId = ctx.a.report.employeeId;
      const added = await call(
        "admin",
        "POST",
        `/employees/${employeeId}/memberships`,
        {
          departmentId: secondDepartmentId,
          role: "ZZ-PRIVATE-ROLE",
          startDate: "2031-02-01",
        },
      );
      expect(added.status).toBe(201);
      await expectUpdated(employeeId);
      expect(JSON.stringify(await outbox())).not.toContain("ZZ-PRIVATE");
      await ctx.db.sql`DELETE FROM webhook_delivery_outbox`;
      const {
        membership: { id },
      } = (await added.json()) as { membership: { id: string } };
      const ended = await call(
        "admin",
        "POST",
        `/employees/${employeeId}/memberships/${id}/end`,
        { endDate: "2031-03-31" },
      );
      expect(ended.status).toBe(200);
      await expectUpdated(employeeId);
    });

    it("is queued when a kiosk badge is set or cleared, never with the badge", async () => {
      const employeeId = ctx.a.peer.employeeId;
      const set = await call("admin", "PUT", `/people/${employeeId}/badge`, {
        badgeId: "ZZ-BADGE-77",
      });
      expect(set.status).toBe(200);
      await expectUpdated(employeeId);
      expect(JSON.stringify(await outbox())).not.toContain("ZZ-BADGE");
      await ctx.db.sql`DELETE FROM webhook_delivery_outbox`;
      const cleared = await call(
        "admin",
        "DELETE",
        `/people/${employeeId}/badge`,
      );
      expect(cleared.status).toBe(200);
      await expectUpdated(employeeId);
    });

    it("is not queued when those changes are refused", async () => {
      const peer = ctx.a.peer.employeeId;
      const refused = [
        await call("report", "POST", `/employees/${peer}/employment-history`, {
          jobTitle: "Nope",
          employmentType: "full_time",
          startDate: "2031-05-01",
        }),
        await call("report", "POST", `/employees/${peer}/memberships`, {
          departmentId: secondDepartmentId,
          startDate: "2031-05-01",
        }),
        await call("report", "PUT", `/people/${peer}/badge`, {
          badgeId: "ZZ-NOPE-1",
        }),
        // Another tenant's employee: not found, nothing queued anywhere.
        await call("admin", "PUT", `/people/${ctx.b.peer.employeeId}/badge`, {
          badgeId: "ZZ-NOPE-2",
        }),
      ];
      expect(refused.map((r) => r.status)).toEqual([403, 403, 403, 404]);
      expect(await outbox()).toEqual([]);
    });
  });

  describe("a refused change queues nothing", () => {
    it("leave: an overlapping request and a decision out of scope", async () => {
      // The fixture's pending request of `report` covers 2030-06-03.
      const overlap = await call("report", "POST", "/leave/requests", {
        leaveTypeId: ctx.ra.leaveTypeId,
        startDate: "2030-06-03",
        endDate: "2030-06-03",
      });
      expect(overlap.status).toBeGreaterThanOrEqual(400);
      expect(overlap.status).toBeLessThan(500);
      const decide = await call(
        "peer",
        "POST",
        `/leave/requests/${ctx.ra.leaveRequestId}/decide`,
        { decision: "approve" },
      );
      expect(decide.status).toBe(403);
      expect(await outbox()).toEqual([]);
    });

    it("time: a clock-out without a clock-in", async () => {
      const res = await call("report", "POST", "/time/clock", {
        eventType: "clock_out",
      });
      expect(res.status).toBeGreaterThanOrEqual(400);
      expect(res.status).toBeLessThan(500);
      expect(await outbox()).toEqual([]);
    });

    it("documents: an upload and a new version by someone not allowed", async () => {
      const upload = await call("report", "POST", "/documents", {
        employeeId: ctx.a.peer.employeeId,
        title: "Not mine",
        category: "contracts",
        filename: "x.pdf",
        mimeType: "application/pdf",
        fileDataBase64: PDF,
      });
      expect(upload.status).toBe(403);
      const version = await call(
        "peer",
        "POST",
        `/documents/${ctx.ra.documentId}/versions`,
        {
          filename: `v-${randomUUID().slice(0, 4)}.pdf`,
          mimeType: "application/pdf",
          fileDataBase64: PDF,
        },
      );
      expect([403, 404]).toContain(version.status);
      expect(await outbox()).toEqual([]);
    });
  });
});
