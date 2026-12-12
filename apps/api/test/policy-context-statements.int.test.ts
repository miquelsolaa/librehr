import { afterAll, beforeAll, describe, expect, it } from "vitest";
import postgres, { type Sql } from "postgres";
import { getTestDatabase, type TestDatabase } from "@librehr/testing";
import {
  DepartmentRepository,
  EmployeeRepository,
  withTenant,
} from "@librehr/db";
import { runMigrations } from "@librehr/db/migrate";
import type { AuthUser } from "@librehr/contracts";
import {
  loadPolicyContext,
  requireEmployeesInScope,
} from "../src/policies/context.js";
import { ForbiddenError, NotFoundError } from "../src/errors/index.js";

/**
 * The policy context is loaded on nearly every request. These tests pin its
 * cost in statements (and what it returns) so a regression to one query per
 * fact, or per employee id, is caught.
 */
const org = "10000000-0000-0000-0000-00000000c101";
const otherOrg = "10000000-0000-0000-0000-00000000c102";
const lead: AuthUser = {
  id: "10000000-0000-0000-0000-00000000c103",
  email: "lead@policy-context.invalid",
  name: "Lead",
  role: "manager",
  organizationId: org,
};
const stranger: AuthUser = {
  id: "10000000-0000-0000-0000-00000000c104",
  email: "stranger@policy-context.invalid",
  name: "Stranger",
  role: "employee",
  organizationId: org,
};
const clock = { now: () => new Date("2026-06-15T10:00:00Z") };

describe("policy context round trips", () => {
  let db: TestDatabase;
  let sql: Sql;
  let statements: string[] = [];
  let leadId: string;
  let reportId: string;
  let memberId: string;
  let outsiderId: string;
  let foreignId: string;
  let dept: string;

  /** Statements a callback issues, without the transaction's own. */
  const counted = async <T>(
    fn: (tx: Parameters<Parameters<typeof withTenant>[2]>[0]) => Promise<T>,
  ): Promise<{ result: T; count: number }> =>
    withTenant(sql, { organizationId: org }, async (tx) => {
      statements = [];
      const result = await fn(tx);
      return { result, count: statements.length };
    });

  beforeAll(async () => {
    const database = await getTestDatabase();
    if (!database) throw new Error("Docker is required for this test");
    db = database;
    await runMigrations(db.connectionString);
    sql = postgres(db.connectionString, {
      max: 1,
      debug: (_connection, query) => {
        statements.push(query);
      },
    });
    await db.sql`INSERT INTO organizations (id, name, slug) VALUES (${org}, 'Policy', 'policy-context-test'), (${otherOrg}, 'Other', 'policy-context-other')`;
    for (const u of [lead, stranger])
      await db.sql`INSERT INTO users (id, email, name) VALUES (${u.id}, ${u.email}, ${u.name})`;
    const employees = new EmployeeRepository();
    const departments = new DepartmentRepository();
    await withTenant(db.sql, { organizationId: org }, async (tx) => {
      dept = (await departments.create(tx, { name: "Led" })).id;
      leadId = (
        await employees.create(tx, {
          userId: lead.id,
          firstName: "Lead",
          lastName: "Person",
          email: lead.email,
        })
      ).id;
      reportId = (
        await employees.create(tx, {
          firstName: "Report",
          lastName: "Person",
          email: "report@policy-context.invalid",
          managerId: leadId,
        })
      ).id;
      memberId = (
        await employees.create(tx, {
          firstName: "Member",
          lastName: "Person",
          email: "member@policy-context.invalid",
          departmentId: dept,
        })
      ).id;
      outsiderId = (
        await employees.create(tx, {
          firstName: "Outsider",
          lastName: "Person",
          email: "outsider@policy-context.invalid",
        })
      ).id;
      await tx`UPDATE departments SET lead_employee_id = ${leadId} WHERE id = ${dept}`;
    });
    await withTenant(db.sql, { organizationId: otherOrg }, async (tx) => {
      foreignId = (
        await employees.create(tx, {
          firstName: "Foreign",
          lastName: "Person",
          email: "foreign@policy-context.invalid",
        })
      ).id;
    });
  });

  afterAll(async () => {
    await sql.end({ timeout: 5 });
    await db.close();
  });

  const setVisibility = (value: string) =>
    db.sql`UPDATE organizations SET secondary_lead_visibility = ${value} WHERE id = ${org}`;

  it("loads a user without an employee in one statement", async () => {
    const { result, count } = await counted((tx) =>
      loadPolicyContext(tx, stranger, clock),
    );
    expect(count).toBe(1);
    expect(result).toEqual({
      userId: stranger.id,
      organizationId: org,
      role: "employee",
      employeeId: undefined,
      departmentId: undefined,
      locationId: undefined,
      reports: [],
    });
  });

  it("loads identity, settings and memberships in two statements", async () => {
    await setVisibility("off");
    const { result, count } = await counted((tx) =>
      loadPolicyContext(tx, lead, clock),
    );
    expect(count).toBe(2);
    expect(result).toMatchObject({
      employeeId: leadId,
      reports: [reportId],
      departmentIds: [],
      leadVisibility: "off",
    });
    expect(result.ledMemberIds).toBeUndefined();
  });

  it("adds the led members only under profile visibility", async () => {
    await setVisibility("profile");
    const { result, count } = await counted((tx) =>
      loadPolicyContext(tx, lead, clock),
    );
    // Was four sequential statements; the last two are now pipelined.
    expect(count).toBe(3);
    expect(result.leadVisibility).toBe("profile");
    expect(result.ledMemberIds).toEqual([memberId]);
    await setVisibility("off");
  });

  it("checks a batch of employees with one query", async () => {
    const employees = new EmployeeRepository();
    const { result, count } = await counted(async (tx) => {
      const ctx = await loadPolicyContext(
        tx,
        { ...lead, role: "admin" },
        clock,
      );
      statements = [];
      return requireEmployeesInScope(
        ctx,
        "time.record.correct",
        [outsiderId, reportId, outsiderId, memberId],
        (ids) => employees.findScopeByIds(tx, ids),
      );
    });
    expect(count).toBe(1);
    // Request order, duplicates removed.
    expect(result.map((e) => e.id)).toEqual([outsiderId, reportId, memberId]);
  });

  it("answers 404 for another tenant's employee and 403 outside scope", async () => {
    const employees = new EmployeeRepository();
    const check = (ids: string[]) =>
      counted(async (tx) =>
        requireEmployeesInScope(
          await loadPolicyContext(tx, lead, clock),
          "time.record.correct",
          ids,
          (batch) => employees.findScopeByIds(tx, batch),
        ),
      );
    await expect(check([reportId, foreignId])).rejects.toBeInstanceOf(
      NotFoundError,
    );
    await expect(check([reportId, outsiderId])).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    // The first offending id decides, as with the per-id lookups.
    await expect(check([outsiderId, foreignId])).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    expect((await check([reportId])).result.map((e) => e.id)).toEqual([
      reportId,
    ]);
  });
});
