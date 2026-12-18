import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  bootTwoTenantApp,
  type TwoTenantContext,
} from "./support/authz-matrix.js";
import { as } from "./support/fixture-app.js";

// EMP-006: the import stores what the file says. An empty cell never becomes
// a made-up national id, job title, contract type or location, because those
// values would later reach the gestoría export and the data-subject export
// as if they were real. Authorization and tenancy of the route are covered
// by employees-write-authz.int.test.ts.

interface ImportReport {
  valid: boolean;
  importedCount: number;
  errors: { row: number; field: string; message: string }[];
}

interface StoredRow {
  nationalId: string | null;
  iban: string | null;
  locationId: string | null;
  jobTitle: string | null;
  employmentType: string | null;
  startDate: string | null;
}

describe("POST /v1/employees/import stores only what the CSV holds (EMP-006)", () => {
  let ctx: TwoTenantContext;
  let dept: string;
  let locationName: string;
  let locationId: string;

  const email = (label: string) =>
    `${label}-${randomUUID().slice(0, 8)}@fixture.invalid`;

  async function importCsv(csvContent: string): Promise<ImportReport> {
    const res = await ctx.app.request("/v1/employees/import", {
      method: "POST",
      headers: as(ctx.a.admin, true),
      body: JSON.stringify({ csvContent }),
    });
    expect(res.status).toBe(200);
    return (await res.json()) as ImportReport;
  }

  async function stored(address: string): Promise<StoredRow[]> {
    return ctx.db.sql<StoredRow[]>`
      SELECT e.national_id_encrypted AS "nationalId",
             e.iban_encrypted AS iban,
             e.location_id AS "locationId",
             p.job_title AS "jobTitle",
             p.employment_type AS "employmentType",
             p.start_date::text AS "startDate"
      FROM employees e
      LEFT JOIN employments p ON p.employee_id = e.id
      WHERE e.organization_id = ${ctx.a.orgId} AND e.email = ${address}`;
  }

  beforeAll(async () => {
    ctx = await bootTwoTenantApp({
      rateLimits: { employeeImport: { windowMs: 60_000, max: 1000 } },
    });
    dept = `Fixture dept ${ctx.a.orgId.slice(0, 8)}`;
    locationName = `Import site ${randomUUID().slice(0, 8)}`;
    const [loc] = await ctx.db.sql<{ id: string }[]>`
      INSERT INTO locations (organization_id, name, region, city)
      VALUES (${ctx.a.orgId}, ${locationName}, 'CT', 'Girona') RETURNING id`;
    if (!loc) throw new Error("fixture insert failed");
    locationId = loc.id;
    // Two locations sharing a name cannot be told apart by name.
    await ctx.db.sql`
      INSERT INTO locations (organization_id, name, region, city)
      VALUES (${ctx.a.orgId}, 'Twin site', 'CT', 'Girona'),
             (${ctx.a.orgId}, 'twin site', 'CT', 'Olot')`;
    // The same name in tenant B must stay unknown to tenant A.
    await ctx.db.sql`
      INSERT INTO locations (organization_id, name, region, city)
      VALUES (${ctx.b.orgId}, 'Only in B', 'CT', 'Girona')`;
  });
  afterAll(async () => {
    if (ctx) await ctx.db.close();
  });

  it("stores no national id, job, contract type or location for empty cells", async () => {
    const address = email("bare");
    const report = await importCsv(
      `firstName,lastName,email,department,nationalId,jobTitle,employmentType,location\nBare,Row,${address},${dept},,,,`,
    );
    expect(report).toMatchObject({ valid: true, importedCount: 1 });
    expect(await stored(address)).toEqual([
      {
        nationalId: null,
        iban: null,
        locationId: null,
        jobTitle: null,
        employmentType: null,
        startDate: null,
      },
    ]);

    const [row] = await ctx.db.sql<{ id: string }[]>`
      SELECT id FROM employees WHERE email = ${address}`;
    const reveal = await ctx.app.request(`/v1/employees/${row?.id}/reveal`, {
      method: "POST",
      headers: as(ctx.a.admin, true),
      body: JSON.stringify({ field: "nationalId" }),
    });
    expect(await reveal.json()).toEqual({ field: "nationalId", value: null });
  });

  it("stores the job title, contract type, location and start date given", async () => {
    const address = email("full");
    const report = await importCsv(
      `first_name,last_name,email,department_name,job_title,contract_type,location_name,hire_date\nFull,Row,${address},${dept},Designer,temporal,${locationName.toUpperCase()},2030-02-01`,
    );
    expect(report).toMatchObject({ valid: true, importedCount: 1 });
    expect(await stored(address)).toEqual([
      {
        nationalId: null,
        iban: null,
        locationId,
        jobTitle: "Designer",
        employmentType: "temporal",
        startDate: "2030-02-01",
      },
    ]);
  });

  it("reads a semicolon file with a BOM and quoted cells, as Spanish Excel saves it", async () => {
    const address = email("excel");
    const report = await importCsv(
      "\uFEFFfirst_name;last_name;email;department;job_title;contract_type\r\n" +
        `Ana;Puig;${address};${dept};"Técnica; nivel ""2""";indefinido\r\n`,
    );
    expect(report).toMatchObject({ valid: true, importedCount: 1 });
    expect(await stored(address)).toEqual([
      {
        nationalId: null,
        iban: null,
        locationId: null,
        jobTitle: 'Técnica; nivel "2"',
        employmentType: "indefinido",
        startDate: expect.any(String),
      },
    ]);
  });

  it("fails the row, and writes nothing, when a job title has no contract type", async () => {
    const kept = email("kept");
    const address = email("no-type");
    const report = await importCsv(
      `firstName,lastName,email,department,jobTitle,employmentType\nKept,Row,${kept},${dept},,\nNo,Type,${address},${dept},Designer,`,
    );
    expect(report).toMatchObject({ valid: false, importedCount: 0 });
    expect(report.errors).toEqual([
      {
        row: 3,
        field: "employmentType",
        message: "A contract type is required when a job title is given",
      },
    ]);
    expect(await stored(kept)).toEqual([]);
    expect(await stored(address)).toEqual([]);
  });

  it.each([
    ["unknown", "Atlantis"],
    ["shared by two locations", "Twin site"],
    ["of another organization", "Only in B"],
  ])("fails the row for a location name %s", async (_label, name) => {
    const address = email("loc");
    const report = await importCsv(
      `firstName,lastName,email,department,location\nLoc,Row,${address},${dept},${name}`,
    );
    expect(report).toMatchObject({ valid: false, importedCount: 0 });
    expect(report.errors).toEqual([
      { row: 2, field: "location", message: "Unknown or ambiguous location" },
    ]);
    expect(await stored(address)).toEqual([]);
  });
});
