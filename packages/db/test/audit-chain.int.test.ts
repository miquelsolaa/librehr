import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createRoleSeparatedDatabase,
  getTestDatabase,
  type RoleSeparatedDatabase,
  type TestDatabase,
} from "@librehr/testing";
import { runMigrations } from "../src/migrate.js";
import { withTenant } from "../src/with-tenant.js";
import { lockAuditOrganizations } from "../src/repositories/audit.repository.js";

describe("ADM-002 audit chain", () => {
  let base: TestDatabase;
  let db: RoleSeparatedDatabase;
  const orgA = randomUUID();
  const orgB = randomUUID();

  beforeAll(async () => {
    const database = await getTestDatabase();
    if (!database) throw new Error("Docker is required for audit chain tests");
    base = database;
    db = await createRoleSeparatedDatabase(base);
    await runMigrations(db.ownerConnectionString);
    for (const org of [orgA, orgB]) {
      await db.adminSql`INSERT INTO organizations (id, name, slug) VALUES (${org}, ${org}, ${org})`;
    }
  }, 60000);
  afterAll(async () => {
    if (db) await db.close();
    if (base) await base.close();
  });

  it("serializes concurrent writers and isolates verification by tenant", async () => {
    await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        withTenant(db.appSql, { organizationId: orgA }, async (tx) => {
          await tx`INSERT INTO audit_log (action, resource_type, metadata)
          VALUES ('test.concurrent', 'test', ${tx.json({ i })})`;
        }),
      ),
    );
    // Entries are linked at commit (0080), so verify in a later transaction.
    await withTenant(db.appSql, { organizationId: orgB }, async (tx) => {
      await tx`INSERT INTO audit_log (action, resource_type) VALUES ('test.other', 'test')`;
    });
    await withTenant(db.appSql, { organizationId: orgB }, async (tx) => {
      expect(await tx`SELECT * FROM librehr_verify_audit_chain()`).toEqual([]);
    });
    await withTenant(db.appSql, { organizationId: orgA }, async (tx) => {
      expect(await tx`SELECT * FROM librehr_verify_audit_chain()`).toEqual([]);
      const rows = await tx<
        { seq: number }[]
      >`SELECT chain_seq::int AS seq FROM audit_log ORDER BY chain_seq`;
      expect(rows.map((row) => row.seq)).toEqual(
        Array.from({ length: 12 }, (_, i) => i + 1),
      );
    });
  });

  it("orders multi-tenant audit locks against a concurrent reset", async () => {
    const [first, second] = [randomUUID(), randomUUID()].sort() as [
      string,
      string,
    ];
    for (const org of [first, second]) {
      await db.adminSql`INSERT INTO organizations (id, name, slug) VALUES (${org}, ${org}, ${org})`;
    }
    let releaseReady!: () => void;
    const ready = new Promise<void>((resolve) => {
      releaseReady = resolve;
    });
    let releaseReset!: (pid: number) => void;
    const resetStarted = new Promise<number>((resolve) => {
      releaseReset = resolve;
    });
    const enable = withTenant(
      db.appSql,
      { organizationId: first },
      async (tx) => {
        await tx`SET LOCAL lock_timeout = '10s'`;
        // 2FA audits revoked tokens before the current organization.
        await lockAuditOrganizations(tx, [second, first]);
        releaseReady();
        const pid = await resetStarted;
        let blocked = false;
        for (let attempt = 0; attempt < 200 && !blocked; attempt++) {
          const [row] = await db.adminSql<{ blocked: boolean }[]>`
          SELECT cardinality(pg_blocking_pids(${pid})) > 0 AS blocked`;
          blocked = row?.blocked ?? false;
        }
        expect(blocked).toBe(true);
        await tx`SELECT set_config('app.current_org', ${second}, true)`;
        await tx`INSERT INTO audit_log (action) VALUES ('token.revoke')`;
        await tx`SELECT set_config('app.current_org', ${first}, true)`;
        await tx`INSERT INTO audit_log (action) VALUES ('auth.2fa.enable')`;
      },
    );
    await ready;
    const reset = withTenant(
      db.appSql,
      { organizationId: first },
      async (tx) => {
        await tx`SET LOCAL lock_timeout = '10s'`;
        const [row] = await tx<
          { pid: number }[]
        >`SELECT pg_backend_pid() AS pid`;
        releaseReset(row!.pid);
        // Password reset's SQL function audits organizations in ascending order.
        await tx`INSERT INTO audit_log (action) VALUES ('auth.password_reset')`;
        await tx`SELECT set_config('app.current_org', ${second}, true)`;
        await tx`INSERT INTO audit_log (action) VALUES ('auth.password_reset')`;
      },
    );
    await Promise.all([enable, reset]);
    for (const org of [first, second]) {
      await withTenant(db.appSql, { organizationId: org }, async (tx) => {
        expect(await tx`SELECT * FROM librehr_verify_audit_chain()`).toEqual(
          [],
        );
      });
    }
  }, 20000);

  it("preserves worker bootstrap grants without opening chain links", async () => {
    await db.adminSql`SELECT public.librehr_grant_worker_privileges()`;
    const [grants] = await db.adminSql<
      { audit: boolean; outbox: boolean; dispatch: boolean; links: boolean }[]
    >`
      SELECT has_function_privilege('librehr_worker', 'public.librehr_verify_audit_chain()', 'EXECUTE') AS audit,
        has_table_privilege('librehr_worker', 'public.notice_email_outbox', 'UPDATE') AS outbox,
        has_function_privilege('librehr_worker', 'public.librehr_due_notice_emails(integer)', 'EXECUTE') AS dispatch,
        has_table_privilege('librehr_worker', 'public.audit_chain_links', 'UPDATE') AS links`;
    expect(grants).toEqual({
      audit: true,
      outbox: true,
      dispatch: true,
      links: false,
    });
  });

  it("denies runtime changes to chain links", async () => {
    await expect(
      withTenant(db.appSql, { organizationId: orgA }, async (tx) => {
        await tx`UPDATE audit_chain_links SET purged = true`;
      }),
    ).rejects.toThrow(/permission denied/);
  });

  it("detects a missing audit entry and a broken predecessor", async () => {
    await withTenant(db.adminSql, { organizationId: orgB }, async (tx) => {
      await tx`ALTER TABLE audit_log DISABLE TRIGGER prevent_mod_audit_log`;
      await tx`ALTER TABLE audit_log DISABLE TRIGGER audit_log_chain_purge`;
      await tx`DELETE FROM audit_log WHERE organization_id = ${orgB}`;
      await tx`ALTER TABLE audit_log ENABLE TRIGGER audit_log_chain_purge`;
      await tx`ALTER TABLE audit_log ENABLE TRIGGER prevent_mod_audit_log`;
    });
    await withTenant(db.appSql, { organizationId: orgB }, async (tx) => {
      expect(
        await tx`SELECT * FROM librehr_verify_audit_chain()`,
      ).toMatchObject([{ problem: "missing_row" }]);
    });
    await withTenant(db.adminSql, { organizationId: orgB }, async (tx) => {
      await tx`UPDATE audit_chain_links SET prev_hash = 'forged' WHERE organization_id = ${orgB}`;
    });
    await withTenant(db.appSql, { organizationId: orgB }, async (tx) => {
      expect(
        await tx`SELECT * FROM librehr_verify_audit_chain()`,
      ).toMatchObject([{ problem: "broken_link" }]);
    });
  });

  it("detects changes even when append-only protection is bypassed by an administrator", async () => {
    await withTenant(db.adminSql, { organizationId: orgA }, async (tx) => {
      await tx`ALTER TABLE audit_log DISABLE TRIGGER prevent_mod_audit_log`;
      await tx`UPDATE audit_log SET action = 'test.tampered' WHERE chain_seq = 1 AND organization_id = ${orgA}`;
      await tx`ALTER TABLE audit_log ENABLE TRIGGER prevent_mod_audit_log`;
    });
    await withTenant(db.appSql, { organizationId: orgA }, async (tx) => {
      expect(
        await tx`SELECT * FROM librehr_verify_audit_chain()`,
      ).toMatchObject([{ seq: "1", problem: "row_mismatch" }]);
    });
  });
});
