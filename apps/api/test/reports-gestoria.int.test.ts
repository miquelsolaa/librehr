import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  sealColumn,
  TimeRepository,
  TokenRepository,
  withTenant,
} from "@librehr/db";
import { runMigrations } from "@librehr/db/migrate";
import {
  getTestDatabase,
  seedScopedOrg,
  type FixturePerson,
  type ScopedOrgFixture,
  type TestDatabase,
} from "@librehr/testing";
import { createApp } from "../src/app.js";
import { as, fixtureAuthPort } from "./support/fixture-app.js";
import {
  createTimeChainSigner,
  resolveTimeChainKey,
} from "../src/lib/time-chain.js";

describe("gestoría export (RPT-002)", () => {
  let db: TestDatabase;
  let a: ScopedOrgFixture;
  let b: ScopedOrgFixture;
  let app: ReturnType<typeof createApp>;

  const aId = "00000000T";
  const bId = "00000001R";

  async function seedEmployment(org: ScopedOrgFixture, nationalId: string) {
    await withTenant(db.sql, { organizationId: org.orgId }, async (tx) => {
      await tx`
        INSERT INTO employments (employee_id, job_title, start_date)
        SELECT id, 'Support', '2025-01-01' FROM employees WHERE organization_id = ${org.orgId}
          AND id <> ${org.auditor.employeeId}
      `;
      const sealed = sealColumn(nationalId, {
        table: "employees",
        column: "national_id_encrypted",
        organizationId: org.orgId,
        rowId: org.report.employeeId,
      });
      await tx`
        UPDATE employees SET national_id_encrypted = ${sealed} WHERE id = ${org.report.employeeId}
      `;
    });
  }

  beforeAll(async () => {
    const database = await getTestDatabase();
    if (!database)
      throw new Error("Docker is required for gestoría export tests");
    db = database;
    await runMigrations(db.connectionString);
    a = await seedScopedOrg(db.sql, "gestoria-a");
    b = await seedScopedOrg(db.sql, "gestoria-b");
    await seedEmployment(a, aId);
    await seedEmployment(b, bId);
    app = createApp({
      sql: await db.appSql(),
      authPort: fixtureAuthPort([
        a.admin,
        a.report,
        a.manager,
        a.auditor,
        b.admin,
      ]),
    });
  }, 60_000);

  afterAll(async () => {
    await db?.close();
  });

  const base = "/v1/reports/gestoria/export?periodYearMonth=2026-03";
  const download = (person: FixturePerson, query = "") =>
    app.request(base + query, { headers: as(person) });

  it("denies anonymous and non-administrator callers", async () => {
    expect((await app.request(base)).status).toBe(401);
    for (const person of [a.report, a.manager, a.auditor]) {
      expect((await download(person)).status).toBe(403);
    }
  });

  it("denies an administrator's personal access token", async () => {
    const token = `lhr_${randomBytes(24).toString("hex")}`;
    await withTenant(db.sql, { organizationId: a.orgId }, async (tx) => {
      await tx`
        INSERT INTO personal_access_tokens (user_id, name, token_hash, prefix, scopes)
        VALUES (${a.admin.id}, 'Export token', ${TokenRepository.hashToken(token)}, 'lhr_test', '["admin"]'::jsonb)
      `;
    });
    const res = await app.request(base, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(403);
  });

  it.each([
    "&format=zip",
    "&columns=unknown",
    "&columns=employeeId,employeeId",
  ])("validates the query %s", async (query) => {
    expect((await download(a.admin, query)).status).toBe(400);
  });

  it("rejects a month in year zero before querying PostgreSQL", async () => {
    const res = await app.request(base.replace("2026", "0000"), {
      headers: as(a.admin),
    });
    expect(res.status).toBe(400);
  });

  it("exports the header when no employees were employed in the requested month", async () => {
    const res = await app.request(
      "/v1/reports/gestoria/export?periodYearMonth=2024-01",
      { headers: as(a.admin) },
    );
    expect(res.status).toBe(200);
    expect((await res.text()).trim().split("\r\n")).toEqual([
      expect.stringContaining("Periodo,Id_Empleado"),
    ]);
  });

  it("uses internal employee identifiers by default", async () => {
    const res = await download(a.admin);
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    const csv = await res.text();
    expect(csv).toContain("Periodo,Id_Empleado");
    expect(csv).toContain(a.report.employeeId);
    expect(csv).not.toContain(aId);
    expect(csv).not.toContain(b.report.employeeId);
  });

  it("includes plaintext DNI/NIE only for the authorized tenant and audits the export", async () => {
    const query = "&columns=nationalId:DNI,employeeId,employedDays";
    const res = await download(a.admin, query);
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Disposition")).toBe(
      'attachment; filename="gestoria-2026-03.csv"',
    );
    const csv = await res.text();
    expect(csv).toContain("DNI,Id_Empleado,Dias_Alta");
    expect(csv).toContain(`${aId},${a.report.employeeId},31`);
    expect(csv).not.toContain(bId);
    const other = await (await download(b.admin, query)).text();
    expect(other).toContain(`${bId},${b.report.employeeId},31`);
    expect(other).not.toContain(aId);

    const events = await db.sql<{ metadata: unknown }[]>`
      SELECT metadata FROM audit_log
      WHERE organization_id = ${a.orgId} AND action = 'report.gestoria_export'
      ORDER BY created_at DESC LIMIT 1
    `;
    expect(events[0]?.metadata).toMatchObject({
      period: "2026-03",
      format: "csv",
      columns: ["nationalId", "employeeId", "employedDays"],
      includesNationalId: true,
    });
    expect(JSON.stringify(events[0]?.metadata)).not.toContain(aId);
  });

  it("downloads a workbook as XLSX", async () => {
    const res = await download(a.admin, "&format=xlsx&columns=employeeId");
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toContain("spreadsheetml.sheet");
    expect(res.headers.get("Content-Disposition")).toBe(
      'attachment; filename="gestoria-2026-03.xlsx"',
    );
    const workbook = Buffer.from(await res.arrayBuffer());
    expect(workbook.subarray(0, 4)).toEqual(Buffer.from([0x50, 0x4b, 3, 4]));
    expect(workbook.includes(Buffer.from(a.report.employeeId))).toBe(true);
    expect(workbook.includes(Buffer.from(b.report.employeeId))).toBe(false);
  });

  it("exports a 31-day month for 5,000 employees", async () => {
    const org = await seedScopedOrg(db.sql, "gestoria-at-scale");
    const largeApp = createApp({
      sql: await db.appSql(),
      authPort: fixtureAuthPort([org.admin]),
    });
    await db.sql`
      INSERT INTO employees (organization_id, first_name, last_name, email)
      SELECT ${org.orgId}, 'Sample', 'Scale ' || n::text,
             'sample-scale-' || n::text || '@example.invalid'
      FROM generate_series(1, 4996) AS n
    `;
    await seedEmployment(org, aId);
    await withTenant(db.sql, { organizationId: org.orgId }, async (tx) => {
      await tx`
        WITH default_schedule AS (
          INSERT INTO schedules (organization_id, name, is_default)
          VALUES (${org.orgId}, 'Sample schedule', true)
          RETURNING id
        )
        INSERT INTO schedule_rules (organization_id, schedule_id, day_of_week, expected_hours)
        SELECT ${org.orgId}, id, day, 8 FROM default_schedule CROSS JOIN generate_series(1, 7) AS day
      `;
      const time = new TimeRepository();
      const signer = createTimeChainSigner(resolveTimeChainKey(undefined));
      const actor = {
        organizationId: org.orgId,
        employeeId: org.report.employeeId,
        actorId: org.report.id,
      };
      await time.appendEvent(tx, signer, {
        ...actor,
        eventType: "clock_in",
        occurredAt: new Date("2026-03-02T08:00:00Z"),
        source: "web",
      });
      const original = await time.appendEvent(tx, signer, {
        ...actor,
        eventType: "clock_out",
        occurredAt: new Date("2026-03-02T15:00:00Z"),
        source: "web",
      });
      await time.appendEvent(tx, signer, {
        ...actor,
        actorId: org.admin.id,
        eventType: "clock_out",
        occurredAt: new Date("2026-03-02T16:00:00Z"),
        source: "manual",
        reason: "Sample corrected punch",
        refEventId: original.id,
      });
    });

    const res = await largeApp.request(
      base + "&columns=employeeId,firstName,lastName,workedHours",
      {
        headers: as(org.admin),
      },
    );
    expect(res.status).toBe(200);
    const lines = (await res.text()).trim().split(/\r?\n/);
    expect(lines).toHaveLength(5001);
    expect(lines.some((line) => line.endsWith(",Sample,Scale 4996,0"))).toBe(
      true,
    );
    expect(
      lines.find((line) => line.startsWith(org.report.employeeId + ",")),
    ).toMatch(/,8$/);
    expect(lines.some((line) => line.includes(b.report.employeeId))).toBe(
      false,
    );
    const spreadsheet = await largeApp.request(base + "&format=xlsx", {
      headers: as(org.admin),
    });
    expect(spreadsheet.status).toBe(200);
    const bytes = Buffer.from(await spreadsheet.arrayBuffer());
    expect(bytes.subarray(0, 2).toString()).toBe("PK");
    expect(bytes.includes("Scale 4996")).toBe(true);

    await db.sql`
      INSERT INTO employees (organization_id, first_name, last_name, email)
      VALUES (${org.orgId}, 'Sample', 'Beyond budget', 'too-large@example.invalid')
    `;
    const oversized = await largeApp.request(base, { headers: as(org.admin) });
    expect(oversized.status).toBe(422);
    expect(await oversized.json()).toMatchObject({ code: "REPORT_TOO_LARGE" });
  }, 45_000);
});
