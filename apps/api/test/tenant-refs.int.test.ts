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
import { createApp } from "../src/app.js";
import type { StoragePort } from "../src/ports/storage.js";
import { as, fixtureAuthPort } from "./support/fixture-app.js";

class CountingStorage implements StoragePort {
  puts = 0;
  private files = new Map<string, Buffer>();
  async put(key: string, data: Buffer) {
    this.puts += 1;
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

// AGENTS.md section 5 (Tenancy), EMP-002, DOC-001, LEA-003: ids taken from a
// request body must belong to the caller's tenant. A foreign id gets the same
// 404 as an id that does not exist anywhere, so there is no existence oracle.
describe("tenant references in request bodies", () => {
  let db: TestDatabase;
  let app: ReturnType<typeof createApp>;
  let a: ScopedOrgFixture;
  let b: ScopedOrgFixture;
  const storage = new CountingStorage();
  let deptA = "";
  let deptB = "";
  let locA = "";
  let locB = "";

  async function seedDepartmentAndLocation(orgId: string, label: string) {
    const [dept] = await db.sql<{ id: string }[]>`
      INSERT INTO departments (organization_id, name)
      VALUES (${orgId}, ${`Dept ${label}`}) RETURNING id
    `;
    const [loc] = await db.sql<{ id: string }[]>`
      INSERT INTO locations (organization_id, name, region, city)
      VALUES (${orgId}, ${`Office ${label}`}, 'CT', 'Girona') RETURNING id
    `;
    return { dept: dept!.id, loc: loc!.id };
  }

  const send = (
    method: string,
    path: string,
    who: FixturePerson | null,
    body: unknown,
  ) =>
    app.request(`/v1${path}`, {
      method,
      headers: who ? as(who, true) : { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

  /**
   * A foreign id and a random id must produce byte-identical 404 bodies. The
   * per-request trace id is the only field allowed to differ, so it is
   * stripped before comparing.
   */
  async function expectNoOracle(
    run: (id: string) => Response | Promise<Response>,
    foreignId: string,
    code: string,
  ) {
    const foreign = await run(foreignId);
    const unknown = await run(randomUUID());
    expect(foreign.status).toBe(404);
    expect(unknown.status).toBe(404);
    const withoutTrace = async (res: Response) => {
      const text = await res.text();
      const { traceId: _traceId, ...rest } = JSON.parse(text) as Record<
        string,
        unknown
      >;
      return { text, body: JSON.stringify(rest) };
    };
    const foreignBody = await withoutTrace(foreign);
    const unknownBody = await withoutTrace(unknown);
    expect(foreignBody.body).toBe(unknownBody.body);
    expect(JSON.parse(foreignBody.text)).toMatchObject({ code });
    expect(foreignBody.text).not.toContain(foreignId);
  }

  beforeAll(async () => {
    const database = await getTestDatabase();
    if (!database) throw new Error("Docker is required for this suite");
    db = database;
    await runMigrations(db.connectionString);
    a = await seedScopedOrg(db.sql, "refs-a");
    b = await seedScopedOrg(db.sql, "refs-b");
    ({ dept: deptA, loc: locA } = await seedDepartmentAndLocation(
      a.orgId,
      "A",
    ));
    ({ dept: deptB, loc: locB } = await seedDepartmentAndLocation(
      b.orgId,
      "B",
    ));
    app = createApp({
      sql: await db.appSql(),
      storagePort: storage,
      authPort: fixtureAuthPort([a.admin, a.manager, a.report, b.admin]),
    });
  }, 60000);
  afterAll(async () => {
    if (db) await db.close();
  });

  describe("POST /v1/employees", () => {
    const create = (who: FixturePerson | null, extra: object) =>
      send("POST", "/employees", who, {
        firstName: "New",
        lastName: "Hire",
        email: `hire-${randomUUID().slice(0, 8)}@fixture.invalid`,
        departmentId: deptA,
        ...extra,
      });

    it("accepts a manager and location of the same tenant", async () => {
      const res = await create(a.admin, {
        managerId: a.manager.employeeId,
        locationId: locA,
      });
      expect(res.status).toBe(201);
      expect(await res.json()).toMatchObject({
        managerId: a.manager.employeeId,
        locationId: locA,
      });
    });

    it("returns the unknown-id 404 for another tenant's manager", async () => {
      await expectNoOracle(
        (managerId) => create(a.admin, { managerId }),
        b.manager.employeeId,
        "MANAGER_NOT_FOUND",
      );
    });

    it("returns the unknown-id 404 for another tenant's location", async () => {
      await expectNoOracle(
        (locationId) => create(a.admin, { locationId }),
        locB,
        "LOCATION_NOT_FOUND",
      );
    });

    it("stores nothing when a reference is foreign", async () => {
      const [row] = await db.sql<{ count: number }[]>`
        SELECT count(*)::int AS count FROM employees
        WHERE organization_id = ${a.orgId} AND manager_id = ${b.manager.employeeId}
      `;
      expect(row?.count).toBe(0);
    });

    it("rejects a malformed id, no session, and a role without permission", async () => {
      expect((await create(a.admin, { managerId: "nope" })).status).toBe(400);
      expect((await create(null, {})).status).toBe(401);
      expect((await create(a.report, {})).status).toBe(403);
    });
  });

  describe("PATCH /v1/employees/:id", () => {
    const patch = (who: FixturePerson | null, id: string, body: object) =>
      send("PATCH", `/employees/${id}`, who, { departmentId: deptA, ...body });

    it("accepts same-tenant references and clearing the manager", async () => {
      const res = await patch(a.admin, a.peer.employeeId, {
        managerId: a.manager.employeeId,
        locationId: locA,
      });
      expect(res.status).toBe(200);
      const cleared = await patch(a.admin, a.peer.employeeId, {
        managerId: null,
        locationId: null,
      });
      expect(cleared.status).toBe(200);
      expect(await cleared.json()).toMatchObject({
        managerId: null,
        locationId: null,
      });
    });

    it("returns the unknown-id 404 for foreign references and changes nothing", async () => {
      await expectNoOracle(
        (managerId) => patch(a.admin, a.report.employeeId, { managerId }),
        b.admin.employeeId,
        "MANAGER_NOT_FOUND",
      );
      await expectNoOracle(
        (locationId) => patch(a.admin, a.report.employeeId, { locationId }),
        locB,
        "LOCATION_NOT_FOUND",
      );
      const [row] = await db.sql<
        { manager_id: string | null; location_id: string | null }[]
      >`SELECT manager_id, location_id FROM employees WHERE id = ${a.report.employeeId}`;
      expect(row).toEqual({
        manager_id: a.manager.employeeId,
        location_id: null,
      });
    });

    it("rejects an employee as their own manager", async () => {
      const res = await patch(a.admin, a.report.employeeId, {
        managerId: a.report.employeeId,
      });
      expect(res.status).toBe(422);
      expect(await res.json()).toMatchObject({ code: "SELF_MANAGER" });
    });

    it("rejects a malformed id, no session, and a role without permission", async () => {
      const id = a.report.employeeId;
      expect((await patch(a.admin, id, { locationId: "x" })).status).toBe(400);
      expect((await patch(null, id, {})).status).toBe(401);
      expect((await patch(a.report, id, {})).status).toBe(403);
    });
  });

  describe("POST /v1/documents", () => {
    const upload = (who: FixturePerson | null, extra: object) =>
      send("POST", "/documents", who, {
        title: "Memo",
        category: "company_policies",
        filename: "file.pdf",
        mimeType: "application/pdf",
        fileDataBase64: Buffer.from("%PDF-1.4 fixture").toString("base64"),
        ...extra,
      });

    it("accepts same-tenant targets", async () => {
      for (const extra of [
        { employeeId: a.report.employeeId, category: "contracts" },
        { audienceType: "department", targetDepartmentId: deptA },
        { audienceType: "location", targetLocationId: locA },
      ]) {
        expect((await upload(a.admin, extra)).status).toBe(201);
      }
    });

    it("returns the unknown-id 404 for foreign targets and writes no file", async () => {
      const before = storage.puts;
      await expectNoOracle(
        (employeeId) => upload(a.admin, { employeeId, category: "contracts" }),
        b.report.employeeId,
        "EMPLOYEE_NOT_FOUND",
      );
      await expectNoOracle(
        (targetDepartmentId) =>
          upload(a.admin, { audienceType: "department", targetDepartmentId }),
        deptB,
        "DEPARTMENT_NOT_FOUND",
      );
      await expectNoOracle(
        (targetLocationId) =>
          upload(a.admin, { audienceType: "location", targetLocationId }),
        locB,
        "LOCATION_NOT_FOUND",
      );
      expect(storage.puts).toBe(before);
    });

    it("rejects a malformed id, no session, and a role without permission", async () => {
      expect((await upload(a.admin, { employeeId: "x" })).status).toBe(422);
      expect((await upload(null, {})).status).toBe(401);
      expect((await upload(a.manager, {})).status).toBe(403);
    });
  });

  describe("calendar writes", () => {
    const addHoliday = (who: FixturePerson | null, locationId: string) =>
      send("POST", "/calendar/holidays", who, {
        locationId,
        date: "2027-06-24",
        name: "Sant Joan",
        scope: "local",
      });
    const seed = (who: FixturePerson | null, locationId: string) =>
      send("POST", "/calendar/seed-statutory", who, { locationId, year: 2027 });
    const calendarsFor = async (locationId: string) => {
      const [row] = await db.sql<{ count: number }[]>`
        SELECT count(*)::int AS count FROM holiday_calendars
        WHERE location_id = ${locationId}
      `;
      return row?.count;
    };

    it("adds holidays and seeds statutory ones for a same-tenant location", async () => {
      expect((await addHoliday(a.admin, locA)).status).toBe(201);
      expect((await seed(a.admin, locA)).status).toBe(201);
    });

    it("returns the unknown-id 404 for another tenant's location and creates no calendar", async () => {
      await expectNoOracle(
        (id) => addHoliday(a.admin, id),
        locB,
        "LOCATION_NOT_FOUND",
      );
      await expectNoOracle(
        (id) => seed(a.admin, id),
        locB,
        "LOCATION_NOT_FOUND",
      );
      expect(await calendarsFor(locB)).toBe(0);
    });

    it("rejects a malformed id, no session, and a role without permission", async () => {
      expect((await addHoliday(a.admin, "x")).status).toBe(400);
      expect((await seed(null, locA)).status).toBe(401);
      expect((await addHoliday(a.manager, locA)).status).toBe(403);
      expect((await seed(a.manager, locA)).status).toBe(403);
    });
  });
});
