import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql } from "postgres";
import {
  getTestDatabase,
  seedScopedOrg,
  type FixturePerson,
  type ScopedOrgFixture,
  type TestDatabase,
} from "@librehr/testing";
import { runMigrations } from "@librehr/db/migrate";
import { DocumentRepository, withTenant } from "@librehr/db";
import { createApp } from "../src/app.js";
import { loadPolicyContext } from "../src/policies/context.js";
import {
  canListDocument,
  documentListVisibility,
} from "../src/policies/documents.js";
import { as, fixtureAuthPort } from "./support/fixture-app.js";

// DOC-003: GET /v1/documents applies the visibility rules in the query. One
// document per rule; every persona must list exactly what canListDocument
// allows, whether the rule is applied in SQL or in the policy function.
describe("GET /v1/documents visibility in the query", () => {
  let db: TestDatabase;
  let appSql: Sql;
  let app: ReturnType<typeof createApp>;
  let a: ScopedOrgFixture;
  let b: ScopedOrgFixture;
  /** Document title by id, for readable failures. */
  const titles = new Map<string, string>();

  async function addDocument(
    org: ScopedOrgFixture,
    title: string,
    fields: {
      employeeId?: string;
      category?: string;
      audienceType?: string;
      targetDepartmentId?: string;
      targetLocationId?: string;
    },
  ): Promise<void> {
    const [doc] = await db.sql<{ id: string }[]>`
      INSERT INTO documents (
        organization_id, employee_id, title, category, audience_type,
        target_department_id, target_location_id, created_by_id
      ) VALUES (
        ${org.orgId}, ${fields.employeeId ?? null}, ${title},
        ${fields.category ?? "other"}, ${fields.audienceType ?? "individual"},
        ${fields.targetDepartmentId ?? null}, ${fields.targetLocationId ?? null},
        ${org.admin.id}
      ) RETURNING id`;
    await db.sql`
      INSERT INTO document_versions (
        organization_id, document_id, version_number, storage_key, filename,
        mime_type, size_bytes, sha256_hash, uploaded_by_id
      ) VALUES (
        ${org.orgId}, ${doc!.id}, 1, ${`fixture/${doc!.id}`}, 'file.pdf',
        'application/pdf', 1, ${"0".repeat(64)}, ${org.admin.id}
      )`;
    titles.set(doc!.id, title);
  }

  const listed = async (who: FixturePerson, query = ""): Promise<string[]> => {
    const res = await app.request(`/v1/documents${query}`, {
      headers: as(who),
    });
    expect(res.status).toBe(200);
    return ((await res.json()) as { title: string }[])
      .map((doc) => doc.title)
      .sort();
  };

  beforeAll(async () => {
    const database = await getTestDatabase();
    if (!database) throw new Error("Docker is required for this suite");
    db = database;
    await runMigrations(db.connectionString);
    a = await seedScopedOrg(db.sql, "doclist-a");
    b = await seedScopedOrg(db.sql, "doclist-b");

    const department = async (name: string) =>
      (
        await db.sql<{ id: string }[]>`
          INSERT INTO departments (organization_id, name)
          VALUES (${a.orgId}, ${name}) RETURNING id`
      )[0]!.id;
    const location = async (name: string) =>
      (
        await db.sql<{ id: string }[]>`
          INSERT INTO locations (organization_id, name, city)
          VALUES (${a.orgId}, ${name}, 'Girona') RETURNING id`
      )[0]!.id;
    const primary = await department("Primary");
    const secondary = await department("Secondary");
    const ended = await department("Ended membership");
    const foreign = await department("Not a member");
    const here = await location("Here");
    const elsewhere = await location("Elsewhere");

    // The report: primary department and location, one active secondary
    // department (ORG-007) and one secondary membership that has ended.
    await db.sql`
      UPDATE employees SET department_id = ${primary}, location_id = ${here}
      WHERE id = ${a.report.employeeId}`;
    await db.sql`
      INSERT INTO employee_memberships
        (organization_id, employee_id, department_id, start_date, end_date, created_by)
      VALUES
        (${a.orgId}, ${a.report.employeeId}, ${secondary}, '2020-01-01', NULL, ${a.admin.id}),
        (${a.orgId}, ${a.report.employeeId}, ${ended}, '2020-01-01', '2020-12-31', ${a.admin.id})`;

    await addDocument(a, "report contract", {
      employeeId: a.report.employeeId,
      category: "contracts",
    });
    await addDocument(a, "report payslip", {
      employeeId: a.report.employeeId,
      category: "payslips",
    });
    await addDocument(a, "peer contract", {
      employeeId: a.peer.employeeId,
      category: "contracts",
    });
    await addDocument(a, "peer payslip", {
      employeeId: a.peer.employeeId,
      category: "payslips",
    });
    await addDocument(a, "manager contract", {
      employeeId: a.manager.employeeId,
      category: "contracts",
    });
    await addDocument(a, "company handbook", { audienceType: "company" });
    await addDocument(a, "company payslip notice", {
      audienceType: "company",
      category: "payslips",
    });
    await addDocument(a, "primary department memo", {
      audienceType: "department",
      targetDepartmentId: primary,
    });
    await addDocument(a, "secondary department memo", {
      audienceType: "department",
      targetDepartmentId: secondary,
    });
    await addDocument(a, "ended department memo", {
      audienceType: "department",
      targetDepartmentId: ended,
    });
    await addDocument(a, "foreign department memo", {
      audienceType: "department",
      targetDepartmentId: foreign,
    });
    await addDocument(a, "own location notice", {
      audienceType: "location",
      targetLocationId: here,
    });
    await addDocument(a, "other location notice", {
      audienceType: "location",
      targetLocationId: elsewhere,
    });
    await addDocument(b, "other tenant handbook", { audienceType: "company" });
    await addDocument(b, "other tenant contract", {
      employeeId: b.report.employeeId,
      category: "contracts",
    });

    appSql = await db.appSql();
    app = createApp({
      sql: appSql,
      authPort: fixtureAuthPort([
        a.admin,
        a.manager,
        a.report,
        a.peer,
        a.auditor,
      ]),
    });
  }, 60000);
  afterAll(async () => {
    if (db) await db.close();
  });

  it.each(["admin", "manager", "report", "peer", "auditor"] as const)(
    "the query filter returns exactly what the policy allows for %s",
    async (persona) => {
      const who = a[persona];
      const repo = new DocumentRepository();
      const { filtered, expected } = await withTenant(
        appSql,
        { organizationId: who.organizationId, userId: who.id },
        async (tx) => {
          const ctx = await loadPolicyContext(tx, who);
          return {
            filtered: await repo.list(tx, {
              visibility: documentListVisibility(ctx),
            }),
            expected: (await repo.list(tx)).filter((doc) =>
              canListDocument(ctx, doc),
            ),
          };
        },
      );
      const names = (rows: { id: string }[]) =>
        rows.map((row) => titles.get(row.id)).sort();
      expect(names(filtered)).toEqual(names(expected));
    },
  );

  it("own folder: an employee lists their own documents and payslips only", async () => {
    expect(await listed(a.report)).toEqual([
      "report contract",
      "report payslip",
    ]);
  });

  it("audiences: company, primary and active secondary department, own location", async () => {
    expect(await listed(a.report, "?isCompanyWide=true")).toEqual([
      "company handbook",
      "own location notice",
      "primary department memo",
      "secondary department memo",
    ]);
  });

  it("audiences: someone in no department or location sees company documents only", async () => {
    expect(await listed(a.peer, "?isCompanyWide=true")).toEqual([
      "company handbook",
    ]);
  });

  it("managers do not list their reports' documents", async () => {
    expect(await listed(a.manager)).toEqual(["manager contract"]);
  });

  it("auditors (no document.read) list nobody's documents, only company notices", async () => {
    expect(await listed(a.auditor)).toEqual([]);
    expect(await listed(a.auditor, "?isCompanyWide=true")).toEqual([
      "company handbook",
    ]);
  });

  it("HR/admin list everything in their organization, payslips included", async () => {
    const all = await listed(a.admin);
    expect(all).toHaveLength(13);
    expect(all).toContain("peer payslip");
    expect(all).toContain("company payslip notice");
    expect(all.some((title) => title.startsWith("other tenant"))).toBe(false);
  });
});
