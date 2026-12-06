import fs from "node:fs";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import postgres, { type Sql } from "postgres";
import {
  createRoleSeparatedDatabase,
  getTestDatabase,
  type RoleSeparatedDatabase,
  type TestDatabase,
} from "@librehr/testing";
import { runMigrations } from "../src/migrate.js";

const migrations = new URL("../migrations/", import.meta.url);
const file = "0055_org_teams.sql";
const createdAt = "2021-08-03T08:12:07.000Z";
const updatedAt = "2024-02-29T14:46:05.000Z";

describe("legacy team upgrade (ORG-003)", () => {
  let base: TestDatabase;
  let db: RoleSeparatedDatabase;
  let owner: Sql;
  let orgA: string;
  let orgB: string;
  let departmentA: string;
  let departmentB: string;
  let leadA: string;
  let leadB: string;

  async function seedOrganization() {
    const id = randomUUID();
    const department = randomUUID();
    const lead = randomUUID();
    await db.adminSql`INSERT INTO organizations (id, name, slug)
      VALUES (${id}, 'Example', ${id})`;
    await db.adminSql`INSERT INTO departments (id, organization_id, name)
      VALUES (${department}, ${id}, 'Operations')`;
    await db.adminSql`INSERT INTO employees (id, organization_id, first_name, last_name, email)
      VALUES (${lead}, ${id}, 'Example', 'Lead', ${`${lead}@example.invalid`})`;
    return { id, department, lead };
  }

  async function seedTeam(
    organizationId: string,
    name: string,
    departmentId: string | null,
    leadId: string | null,
  ) {
    const id = randomUUID();
    await db.adminSql`INSERT INTO teams
      (id, organization_id, name, department_id, lead_employee_id, created_at, updated_at)
      VALUES (${id}, ${organizationId}, ${name}, ${departmentId}, ${leadId}, ${createdAt}, ${updatedAt})`;
    return id;
  }

  const migrate = () =>
    owner.begin(async (tx) => {
      await tx`SELECT set_config('app.current_org', ${orgB}, true)`;
      await tx.unsafe(fs.readFileSync(new URL(file, migrations), "utf8"));
      const [context] = await tx<{ org: string }[]>`
      SELECT current_setting('app.current_org', true) AS org`;
      return context?.org;
    });

  beforeAll(async () => {
    const database = await getTestDatabase();
    if (!database) throw new Error("Docker is required for migration tests");
    base = database;
    db = await createRoleSeparatedDatabase(base);
    owner = postgres(db.ownerConnectionString, { max: 1, onnotice: () => {} });
    for (const migration of fs.readdirSync(migrations).sort()) {
      if (!migration.endsWith(".sql") || migration >= file) continue;
      await owner.begin((tx) =>
        tx.unsafe(fs.readFileSync(new URL(migration, migrations), "utf8")),
      );
    }
    const a = await seedOrganization();
    const b = await seedOrganization();
    ({ id: orgA, department: departmentA, lead: leadA } = a);
    ({ id: orgB, department: departmentB, lead: leadB } = b);
  }, 60000);

  afterAll(async () => {
    if (owner) await owner.end();
    if (db) await db.close();
    if (base) await base.close();
  });

  it.each(["department", "lead", "id", "name"] as const)(
    "rolls back the upgrade for a legacy %s conflict",
    async (conflict) => {
      const first = await seedTeam(orgA, "Response", null, null);
      const invalid = await seedTeam(
        orgA,
        conflict === "name" ? "RESPONSE" : "Escalation",
        conflict === "department" ? departmentB : departmentA,
        conflict === "lead" ? leadB : leadA,
      );
      if (conflict === "id") {
        await db.adminSql`INSERT INTO org_groups (id, organization_id, kind, name)
          VALUES (${invalid}, ${orgB}, 'project', 'Existing project')`;
      }
      try {
        await expect(migrate()).rejects.toMatchObject({
          code: conflict === "id" || conflict === "name" ? "23505" : "23503",
        });
        expect(await db.adminSql`SELECT id FROM teams ORDER BY id`).toEqual(
          [first, invalid].sort().map((id) => ({ id })),
        );
        expect(
          await db.adminSql`SELECT id FROM org_groups WHERE kind = 'team'`,
        ).toEqual([]);
      } finally {
        if (conflict === "id") {
          await db.adminSql`DELETE FROM org_groups WHERE id = ${invalid}`;
        }
        await db.adminSql`DELETE FROM teams WHERE id IN (${first}, ${invalid})`;
      }
    },
  );

  it("rolls back a copied tenant when a later tenant has an invalid reference", async () => {
    // The migration visits tenants in UUID order.
    const earlier =
      orgA < orgB
        ? { id: orgA, department: departmentA }
        : { id: orgB, department: departmentB };
    const later = earlier.id === orgA ? orgB : orgA;
    const valid = await seedTeam(
      earlier.id,
      "Response",
      earlier.department,
      null,
    );
    const invalid = await seedTeam(
      later,
      "Escalation",
      earlier.department,
      null,
    );

    try {
      await expect(migrate()).rejects.toMatchObject({ code: "23503" });
      expect(
        await db.adminSql`SELECT id FROM teams ORDER BY organization_id`,
      ).toEqual([{ id: valid }, { id: invalid }]);
      expect(
        await db.adminSql`SELECT id FROM org_groups WHERE id IN (${valid}, ${invalid})`,
      ).toEqual([]);
      expect(
        await db.adminSql`SELECT column_name FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'org_groups'
            AND column_name = 'department_id'`,
      ).toEqual([]);
    } finally {
      await db.adminSql`DELETE FROM teams WHERE id IN (${valid}, ${invalid})`;
    }
  });

  it("preserves all legacy fields and runtime isolation before dropping teams", async () => {
    const a = await seedTeam(orgA, "  Response  ", departmentA, leadA);
    const b = await seedTeam(orgB, "  Response  ", null, null);
    expect(await migrate()).toBe(orgB);
    expect(
      await db.adminSql`SELECT to_regclass('public.teams') AS table`,
    ).toEqual([{ table: null }]);
    const visible = await db.appSql.begin(async (tx) => {
      await tx`SELECT set_config('app.current_org', ${orgA}, true)`;
      return tx`SELECT id, organization_id, kind, name, department_id, lead_employee_id,
        created_at, updated_at FROM org_groups WHERE id IN (${a}, ${b})`;
    });
    expect(visible).toEqual([
      {
        id: a,
        organization_id: orgA,
        kind: "team",
        name: "  Response  ",
        department_id: departmentA,
        lead_employee_id: leadA,
        created_at: new Date(createdAt),
        updated_at: new Date(updatedAt),
      },
    ]);
    expect(
      await db.adminSql`SELECT department_id, lead_employee_id FROM org_groups
      WHERE id = ${b}`,
    ).toEqual([{ department_id: null, lead_employee_id: null }]);
    expect(await db.appSql`SELECT id FROM org_groups`).toEqual([]);
  });

  it("applies on a fresh production-owner database", async () => {
    const fresh = await createRoleSeparatedDatabase(base);
    try {
      await runMigrations(fresh.ownerConnectionString);
      expect(
        await fresh.adminSql`SELECT to_regclass('public.teams') AS table`,
      ).toEqual([{ table: null }]);
    } finally {
      await fresh.close();
    }
  }, 60000);
});
