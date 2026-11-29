import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  getTestDatabase,
  seedScopedOrg,
  type FixturePerson,
  type ScopedOrgFixture,
  type TestDatabase,
} from "@librehr/testing";
import { runMigrations } from "@librehr/db/migrate";
import { LeaveRepository, withTenant } from "@librehr/db";
import { createApp } from "../src/app.js";
import { as, fixtureAuthPort } from "./support/fixture-app.js";

// LEA-008: GET /leave/delegations returns only what the caller may see. The
// free-text reason can carry special-category data, so a caller without a
// linked employee must get nothing, never the whole organization.
describe("approval delegation list scope (LEA-008)", () => {
  let db: TestDatabase;
  let app: ReturnType<typeof createApp>;
  let a: ScopedOrgFixture;
  let b: ScopedOrgFixture;
  let unlinked: FixturePerson;
  const ids: Record<string, string> = {};

  beforeAll(async () => {
    const database = await getTestDatabase();
    if (!database) throw new Error("Docker is required for this suite");
    db = database;
    await runMigrations(db.connectionString);
    a = await seedScopedOrg(db.sql, "deleg-a");
    b = await seedScopedOrg(db.sql, "deleg-b");

    // A member (manager role) with no employee record.
    const userId = randomUUID();
    const email = `unlinked-${userId.slice(0, 8)}@fixture.invalid`;
    await db.sql`INSERT INTO users (id, email, name) VALUES (${userId}, ${email}, 'Fixture unlinked')`;
    await db.sql`INSERT INTO memberships (organization_id, user_id, role)
      VALUES (${a.orgId}, ${userId}, 'manager')`;
    unlinked = {
      id: userId,
      email,
      name: "Fixture unlinked",
      role: "manager",
      organizationId: a.orgId,
      employeeId: randomUUID(),
    };

    const repo = new LeaveRepository();
    await withTenant(db.sql, { organizationId: a.orgId }, async (tx) => {
      ids["managerToReport"] = (
        await repo.createApprovalDelegation(tx, {
          managerEmployeeId: a.manager.employeeId,
          delegateEmployeeId: a.report.employeeId,
          startDate: "2026-07-01",
          endDate: "2026-07-15",
          reason: "fixture reason one",
        })
      ).id;
      ids["adminToPeer"] = (
        await repo.createApprovalDelegation(tx, {
          managerEmployeeId: a.admin.employeeId,
          delegateEmployeeId: a.peer.employeeId,
          startDate: "2026-08-01",
          endDate: "2026-08-15",
          reason: "fixture reason two",
        })
      ).id;
    });

    app = createApp({
      sql: await db.appSql(),
      authPort: fixtureAuthPort([
        a.admin,
        a.manager,
        a.report,
        a.peer,
        a.auditor,
        b.admin,
        unlinked,
      ]),
    });
  }, 90000);

  afterAll(async () => {
    if (db) await db.close();
  });

  const list = async (person: FixturePerson, query = "") => {
    const res = await app.request(`/v1/leave/delegations${query}`, {
      headers: as(person),
    });
    return {
      status: res.status,
      ids: res.ok
        ? ((await res.json()) as { id: string }[]).map((d) => d.id).sort()
        : [],
    };
  };

  it("returns an empty list to a non-admin without a linked employee", async () => {
    expect(await list(unlinked)).toEqual({ status: 200, ids: [] });
  });

  it("shows other non-admins only the delegations they take part in", async () => {
    expect(await list(a.report)).toEqual({
      status: 200,
      ids: [ids["managerToReport"]],
    });
    expect(await list(a.manager)).toEqual({
      status: 200,
      ids: [ids["managerToReport"]],
    });
    expect(await list(a.peer)).toEqual({
      status: 200,
      ids: [ids["adminToPeer"]],
    });
    expect(await list(a.auditor)).toEqual({ status: 200, ids: [] });
    // A non-admin cannot widen the list with the filter.
    expect(await list(a.peer, `?employeeId=${a.manager.employeeId}`)).toEqual({
      status: 200,
      ids: [ids["adminToPeer"]],
    });
  });

  it("shows admins the organization's delegations, optionally filtered", async () => {
    expect((await list(a.admin)).ids).toEqual(
      [ids["managerToReport"], ids["adminToPeer"]].sort(),
    );
    expect(await list(a.admin, `?employeeId=${a.report.employeeId}`)).toEqual({
      status: 200,
      ids: [ids["managerToReport"]],
    });
    expect((await list(a.admin, "?employeeId=not-a-uuid")).status).toBe(400);
  });

  it("never returns another tenant's delegations", async () => {
    expect(await list(b.admin)).toEqual({ status: 200, ids: [] });
    expect(await list(b.admin, `?employeeId=${a.report.employeeId}`)).toEqual({
      status: 200,
      ids: [],
    });
  });

  it("requires authentication", async () => {
    const res = await app.request("/v1/leave/delegations");
    expect(res.status).toBe(401);
  });
});

// LEA-008: only approvers may delegate, never to themselves or to another
// tenant's employee, and a stored delegation counts only while the
// delegating employee still approves for others (checked at decision time).
describe("approval delegation create and use (LEA-008)", () => {
  let db: TestDatabase;
  let app: ReturnType<typeof createApp>;
  let c: ScopedOrgFixture;
  let d: ScopedOrgFixture;
  // An employee-role user who is still the managerId of `sub`.
  let lead: FixturePerson;
  let sub: FixturePerson;
  let leaveTypeId: string;

  // A window around today in any time zone the organization may use.
  const day = (offset: number) =>
    new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
  const window = { startDate: day(-2), endDate: day(2) };

  async function addPerson(
    orgId: string,
    label: string,
    role: "employee" | "manager",
    managerEmployeeId: string | null,
  ): Promise<FixturePerson> {
    const id = randomUUID();
    const employeeId = randomUUID();
    const email = `${label}-${id.slice(0, 8)}@fixture.invalid`;
    const name = `Fixture ${label}`;
    await db.sql`INSERT INTO users (id, email, name) VALUES (${id}, ${email}, ${name})`;
    await db.sql`INSERT INTO memberships (organization_id, user_id, role)
      VALUES (${orgId}, ${id}, ${role})`;
    await db.sql`INSERT INTO employees (id, organization_id, user_id, manager_id, first_name, last_name, email)
      VALUES (${employeeId}, ${orgId}, ${id}, ${managerEmployeeId}, 'Fixture', ${label}, ${email})`;
    return { id, email, name, role, organizationId: orgId, employeeId };
  }

  async function seedLeave(employeeId: string): Promise<string> {
    return withTenant(db.sql, { organizationId: c.orgId }, async (tx) => {
      const req = await new LeaveRepository().createLeaveRequest(tx, {
        employeeId,
        leaveTypeId,
        startDate: "2026-12-21",
        endDate: "2026-12-21",
        workingDays: 1,
      });
      return req.id;
    });
  }

  /** A row as an older release could store it, bypassing the API checks. */
  async function storeDelegation(
    managerEmployeeId: string,
    delegateEmployeeId: string,
  ): Promise<void> {
    await withTenant(db.sql, { organizationId: c.orgId }, (tx) =>
      new LeaveRepository().createApprovalDelegation(tx, {
        managerEmployeeId,
        delegateEmployeeId,
        ...window,
      }),
    );
  }

  beforeAll(async () => {
    const database = await getTestDatabase();
    if (!database) throw new Error("Docker is required for this suite");
    db = database;
    await runMigrations(db.connectionString);
    c = await seedScopedOrg(db.sql, "deleg-c");
    d = await seedScopedOrg(db.sql, "deleg-d");
    lead = await addPerson(c.orgId, "lead", "employee", null);
    sub = await addPerson(c.orgId, "sub", "employee", lead.employeeId);
    leaveTypeId = await withTenant(
      db.sql,
      { organizationId: c.orgId },
      async (tx) =>
        (
          await new LeaveRepository().createLeaveType(tx, {
            name: "Vacation",
            code: "VAC",
          })
        ).id,
    );

    app = createApp({
      sql: await db.appSql(),
      authPort: fixtureAuthPort([
        c.admin,
        c.manager,
        c.report,
        c.peer,
        c.auditor,
        d.admin,
        d.peer,
        lead,
        sub,
      ]),
    });
  }, 90000);

  afterAll(async () => {
    if (db) await db.close();
  });

  const create = (person: FixturePerson, body: unknown) =>
    app.request("/v1/leave/delegations", {
      method: "POST",
      headers: as(person, true),
      body: JSON.stringify(body),
    });
  const decide = (id: string, person: FixturePerson) =>
    app.request(`/v1/leave/requests/${id}/decide`, {
      method: "POST",
      headers: as(person, true),
      body: JSON.stringify({ decision: "approve" }),
    });
  const pendingLeaveIds = async (person: FixturePerson) => {
    const res = await app.request("/v1/approvals/pending", {
      headers: as(person),
    });
    expect(res.status).toBe(200);
    return (
      (await res.json()) as { leaveRequests: { id: string }[] }
    ).leaveRequests.map((r) => r.id);
  };
  const count = async () =>
    (
      await db.sql<{ n: number }[]>`
        SELECT count(*)::int AS n FROM approval_delegations
        WHERE organization_id = ${c.orgId}`
    )[0]!.n;

  it("requires authentication", async () => {
    const res = await app.request("/v1/leave/delegations", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        delegateEmployeeId: c.peer.employeeId,
        ...window,
      }),
    });
    expect(res.status).toBe(401);
  });

  it("refuses an employee-role user, even one with direct reports", async () => {
    const before = await count();
    expect(
      (await create(lead, { delegateEmployeeId: lead.employeeId, ...window }))
        .status,
    ).toBe(403);
    expect(
      (await create(lead, { delegateEmployeeId: c.peer.employeeId, ...window }))
        .status,
    ).toBe(403);
    expect(
      (
        await create(c.auditor, {
          delegateEmployeeId: c.peer.employeeId,
          ...window,
        })
      ).status,
    ).toBe(403);
    expect(await count()).toBe(before);
  });

  it("does not honour a stored delegation from an employee-role user (escalation regression)", async () => {
    // Rows an older release accepted: a self-delegation and one to a peer.
    await storeDelegation(lead.employeeId, lead.employeeId);
    await storeDelegation(lead.employeeId, c.peer.employeeId);
    const id = await seedLeave(sub.employeeId);

    expect((await decide(id, lead)).status).toBe(403);
    expect((await decide(id, c.peer)).status).toBe(403);
    expect(await pendingLeaveIds(lead)).not.toContain(id);
    expect(await pendingLeaveIds(c.peer)).not.toContain(id);
  });

  it("refuses self-delegation with 422 SELF_DELEGATION", async () => {
    const before = await count();
    const res = await create(c.manager, {
      delegateEmployeeId: c.manager.employeeId,
      ...window,
    });
    expect(res.status).toBe(422);
    expect(((await res.json()) as { code: string }).code).toBe(
      "SELF_DELEGATION",
    );
    expect(await count()).toBe(before);
  });

  it("answers a foreign or unknown delegate with the same 404", async () => {
    const before = await count();
    const foreign = await create(c.manager, {
      delegateEmployeeId: d.peer.employeeId,
      ...window,
    });
    const unknown = await create(c.manager, {
      delegateEmployeeId: randomUUID(),
      ...window,
    });
    expect(foreign.status).toBe(404);
    expect(unknown.status).toBe(404);
    const [fb, ub] = (await Promise.all([foreign.json(), unknown.json()])) as {
      code: string;
      detail: string;
    }[];
    expect(fb!.code).toBe("DELEGATE_NOT_FOUND");
    expect({ code: fb!.code, detail: fb!.detail }).toEqual({
      code: ub!.code,
      detail: ub!.detail,
    });
    expect(await count()).toBe(before);
  });

  it("refuses an end date before the start date with 400", async () => {
    const res = await create(c.manager, {
      delegateEmployeeId: c.peer.employeeId,
      startDate: day(2),
      endDate: day(-2),
    });
    expect(res.status).toBe(400);
  });

  it("lets a manager delegate to a peer, who can then approve the manager's reports", async () => {
    const res = await create(c.manager, {
      delegateEmployeeId: c.peer.employeeId,
      ...window,
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as {
      managerEmployeeId: string;
      delegateEmployeeId: string;
    };
    expect(body.managerEmployeeId).toBe(c.manager.employeeId);
    expect(body.delegateEmployeeId).toBe(c.peer.employeeId);

    const id = await seedLeave(c.report.employeeId);
    expect(await pendingLeaveIds(c.peer)).toContain(id);
    expect((await decide(id, c.peer)).status).toBe(200);
  });

  it("stops honouring a delegation once the delegating manager loses approve scope", async () => {
    const id = await seedLeave(c.report.employeeId);
    await db.sql`UPDATE memberships SET role = 'employee'
      WHERE organization_id = ${c.orgId} AND user_id = ${c.manager.id}`;
    try {
      expect(await pendingLeaveIds(c.peer)).not.toContain(id);
      expect((await decide(id, c.peer)).status).toBe(403);
    } finally {
      await db.sql`UPDATE memberships SET role = 'manager'
        WHERE organization_id = ${c.orgId} AND user_id = ${c.manager.id}`;
    }
  });

  it("stops honouring a delegation once the delegating manager is terminated or their access expires", async () => {
    const id = await seedLeave(c.report.employeeId);
    expect(await pendingLeaveIds(c.peer)).toContain(id);

    await db.sql`UPDATE employees
      SET status = 'terminated', termination_date = ${day(-1)}::date
      WHERE id = ${c.manager.employeeId}`;
    try {
      expect(await pendingLeaveIds(c.peer)).not.toContain(id);
      expect((await decide(id, c.peer)).status).toBe(403);
    } finally {
      await db.sql`UPDATE employees SET status = 'active', termination_date = NULL
        WHERE id = ${c.manager.employeeId}`;
    }

    await db.sql`UPDATE memberships SET access_expires_at = now() - interval '1 hour'
      WHERE organization_id = ${c.orgId} AND user_id = ${c.manager.id}`;
    try {
      expect(await pendingLeaveIds(c.peer)).not.toContain(id);
      expect((await decide(id, c.peer)).status).toBe(403);
    } finally {
      await db.sql`UPDATE memberships SET access_expires_at = NULL
        WHERE organization_id = ${c.orgId} AND user_id = ${c.manager.id}`;
    }

    // Live again: the delegation counts once more.
    expect(await pendingLeaveIds(c.peer)).toContain(id);
  });
});
