import fs from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import postgres, { type Sql } from "postgres";
import {
  createRoleSeparatedDatabase,
  getTestDatabase,
  OWNER_ROLE,
  WORKER_ROLE,
  type RoleSeparatedDatabase,
  type TestDatabase,
} from "@librehr/testing";
import { runMigrations } from "../src/migrate.js";
import { withTenant, type TenantTx } from "../src/with-tenant.js";
import { TimeExportRepository } from "../src/repositories/time-export.repository.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MIGRATION_PATH = path.resolve(
  __dirname,
  "../migrations/0051_worker_role_grants.sql",
);
const APPEND_ONLY_TABLES = ["time_events", "leave_ledger", "audit_log"];

class Rollback extends Error {}

// sec-db finding 1 (ADM-005, TIM-006): worker job handlers run as
// librehr_worker, a NOBYPASSRLS role that inherits librehr_app plus the
// worker-only grants of 0051, instead of the schema owner.
describe("librehr_worker role (0051)", () => {
  let base: TestDatabase;
  let db: RoleSeparatedDatabase;
  let owner: Sql;
  const repo = new TimeExportRepository();
  const orgA = "a5100000-0000-4000-8000-00000000000a";
  const orgB = "b5100000-0000-4000-8000-00000000000b";

  const asWorker = <T>(org: string, fn: (tx: TenantTx) => Promise<T>) =>
    withTenant(db.workerSql, { organizationId: org }, fn);
  const asApp = <T>(org: string, fn: (tx: TenantTx) => Promise<T>) =>
    withTenant(db.appSql, { organizationId: org }, fn);
  const queueExport = (org: string) =>
    asApp(org, (tx) =>
      repo.create(tx, {
        // One active export per requester: a new requester each time.
        requestedBy: randomUUID(),
        format: "csv",
        locale: "es",
        periodStart: "2026-01-01",
        periodEnd: "2026-01-31",
        employeeDays: 10,
      }),
    );

  beforeAll(async () => {
    const database = await getTestDatabase();
    if (!database) throw new Error("Docker is required for worker role tests");
    base = database;
    db = await createRoleSeparatedDatabase(base);
    await runMigrations(db.ownerConnectionString);
    owner = postgres(db.ownerConnectionString, { max: 1, onnotice: () => {} });
    await db.adminSql`INSERT INTO organizations (id, name, slug) VALUES
      (${orgA}, 'Worker A', 'worker-a'), (${orgB}, 'Worker B', 'worker-b')`;
  }, 60000);

  afterAll(async () => {
    if (owner) await owner.end();
    if (db) await db.close();
    if (base) await base.close();
  });

  it("is a plain RLS-bound role that inherits librehr_app and nothing else", async () => {
    const [role] = await db.workerSql<
      {
        user: string;
        superuser: boolean;
        bypassrls: boolean;
        inherit: boolean;
        app: boolean;
        owner: boolean;
        canSetApp: boolean;
      }[]
    >`SELECT current_user AS user, rolsuper AS superuser,
             rolbypassrls AS bypassrls, rolinherit AS inherit,
             pg_has_role(current_user, 'librehr_app', 'USAGE') AS app,
             pg_has_role(current_user, ${OWNER_ROLE}, 'MEMBER') AS owner,
             pg_has_role(current_user, 'librehr_app', 'SET') AS "canSetApp"
      FROM pg_roles WHERE rolname = current_user`;
    expect(role).toEqual({
      user: WORKER_ROLE,
      superuser: false,
      bypassrls: false,
      inherit: false,
      app: true,
      owner: false,
      canSetApp: false,
    });
  });

  it("calls the scheduler and dispatch functions", async () => {
    const orgs = await db.workerSql<{ organization_id: string }[]>`
      SELECT organization_id FROM public.librehr_scheduler_organizations()`;
    expect(orgs.map((o) => o.organization_id)).toEqual(
      expect.arrayContaining([orgA, orgB]),
    );

    const queued = await queueExport(orgA);
    const dispatch = await db.workerSql<{ export_id: string }[]>`
      SELECT export_id FROM public.librehr_queued_time_exports(10)`;
    expect(dispatch.map((d) => d.export_id)).toContain(queued!.id);
  });

  it("updates exports and stores their files only under tenant context", async () => {
    const created = await queueExport(orgB);
    const id = created!.id;

    // Without, or with another, tenant context RLS hides the row.
    const [none] = await db.workerSql<{ n: number }[]>`
      WITH u AS (UPDATE time_exports SET attempts = attempts + 1
                 WHERE id = ${id} RETURNING 1)
      SELECT count(*)::int AS n FROM u`;
    expect(none?.n).toBe(0);
    expect(await asWorker(orgA, (tx) => repo.claim(tx, id))).toBeNull();

    // The export job's full lifecycle runs as the worker.
    expect(await asWorker(orgB, (tx) => repo.claim(tx, id))).toMatchObject({
      status: "running",
      attempts: 1,
    });
    const ready = await asWorker(orgB, (tx) =>
      repo.markReady(tx, id, {
        contentHash: "b".repeat(64),
        employeeCount: 1,
        content: new Uint8Array([1, 2, 3]),
        expiresAt: new Date("2026-01-01T00:00:00Z"),
      }),
    );
    expect(ready).toMatchObject({ status: "ready" });
    expect(await asWorker(orgB, (tx) => repo.markExpired(tx, id))).toBe(true);
    const [files] = await db.adminSql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM time_export_files WHERE export_id = ${id}`;
    expect(files?.n).toBe(0);

    // A file for another tenant's export is refused by RLS.
    await expect(
      asWorker(
        orgA,
        (
          tx,
        ) => tx`INSERT INTO time_export_files (export_id, organization_id, content)
          VALUES (${id}, ${orgB}, '\\x00'::bytea)`,
      ),
    ).rejects.toThrow(/row-level security/i);
  });

  it("cannot rewrite append-only tables or lift their protections", async () => {
    for (const table of APPEND_ONLY_TABLES) {
      for (const statement of [
        `UPDATE ${table} SET organization_id = organization_id`,
        `DELETE FROM ${table}`,
        `TRUNCATE ${table}`,
        `ALTER TABLE ${table} NO FORCE ROW LEVEL SECURITY`,
        `ALTER TABLE ${table} DISABLE TRIGGER ALL`,
      ]) {
        await expect(
          asWorker(orgA, (tx) => tx.unsafe(statement)),
          statement,
        ).rejects.toThrow(/permission denied|must be owner/i);
      }
    }
  });

  it("keeps the API role read-only on exports and away from the worker functions", async () => {
    const created = await queueExport(orgA);
    await expect(
      asApp(orgA, (tx) => repo.claim(tx, created!.id)),
    ).rejects.toThrow(/permission denied/i);
    await expect(
      asApp(
        orgA,
        (tx) => tx`INSERT INTO time_export_files (export_id, content)
          VALUES (${created!.id}, '\\x00'::bytea)`,
      ),
    ).rejects.toThrow(/permission denied/i);
    for (const call of [
      "SELECT * FROM public.librehr_scheduler_organizations()",
      "SELECT * FROM public.librehr_queued_time_exports(10)",
      "SELECT public.librehr_grant_worker_privileges()",
      "SELECT public.librehr_retention_purge_audit_log(now(), '{}')",
    ]) {
      await expect(db.appSql.unsafe(call), call).rejects.toThrow(
        /permission denied/i,
      );
    }
    await expect(
      db.workerSql`SELECT public.librehr_grant_worker_privileges()`,
    ).rejects.toThrow(/permission denied/i);
  });

  it("runs again cleanly with the role present, and without it", async () => {
    const migration = fs.readFileSync(MIGRATION_PATH, "utf-8");
    await owner.begin((tx) => tx.unsafe(migration));

    // Roles are cluster-wide and shared with other test files, so hide
    // librehr_worker inside a transaction that is rolled back.
    let granted: boolean | undefined;
    await expect(
      db.adminSql.begin(async (tx) => {
        await tx.unsafe(
          `ALTER ROLE ${WORKER_ROLE} RENAME TO librehr_worker_hidden`,
        );
        await tx.unsafe(`SET LOCAL ROLE ${OWNER_ROLE}`);
        await tx.unsafe(migration);
        const [row] = await tx<{ granted: boolean }[]>`
          SELECT public.librehr_grant_worker_privileges() AS granted`;
        granted = row?.granted;
        throw new Rollback();
      }),
    ).rejects.toBeInstanceOf(Rollback);
    expect(granted).toBe(false);

    const [role] = await db.adminSql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM pg_roles WHERE rolname = ${WORKER_ROLE}`;
    expect(role?.n).toBe(1);
  });
});
