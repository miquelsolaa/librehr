import { randomUUID } from "node:crypto";
import postgres, { type Sql } from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createRoleSeparatedDatabase,
  getTestDatabase,
  type RoleSeparatedDatabase,
  type TestDatabase,
} from "@librehr/testing";
import { runMigrations } from "../src/migrate.js";
import { withTenant } from "../src/with-tenant.js";

// ADM-002, migration 0080 (audit findings 22 and 45): entries are linked at
// commit, so a long transaction holds the organization's audit lock only
// while it commits, and verification takes no lock at all. 0086 takes the
// locks of all organizations a transaction wrote for in sorted order.
describe("ADM-002 audit chain linked at commit (0080)", () => {
  let base: TestDatabase;
  let db: RoleSeparatedDatabase;
  let owner: Sql;

  const newOrg = async () => {
    const org = randomUUID();
    await db.adminSql`INSERT INTO organizations (id, name, slug) VALUES (${org}, ${org}, ${org})`;
    return org;
  };
  const insert = (org: string, action: string) =>
    withTenant(db.appSql, { organizationId: org }, async (tx) => {
      await tx`SET LOCAL lock_timeout = '2s'`;
      await tx`INSERT INTO audit_log (action, resource_type) VALUES (${action}, 'test')`;
    });
  const verify = (org: string) =>
    withTenant(
      db.appSql,
      { organizationId: org },
      (tx) => tx`SELECT * FROM librehr_verify_audit_chain()`,
    );

  /** Runs `fn` inside an open transaction that has written an audit entry. */
  async function whileOpen(
    org: string,
    first: string,
    fn: () => Promise<void>,
  ): Promise<void> {
    let opened!: () => void;
    const ready = new Promise<void>((resolve) => (opened = resolve));
    let finish!: () => void;
    const done = new Promise<void>((resolve) => (finish = resolve));
    const holder = withTenant(
      db.appSql,
      { organizationId: org },
      async (tx) => {
        await tx`INSERT INTO audit_log (action, resource_type) VALUES (${first}, 'test')`;
        const [pending] = await tx<
          { seq: string | null; hash: string | null }[]
        >`
        SELECT chain_seq AS seq, hash FROM audit_log WHERE action = ${first}`;
        expect(pending).toEqual({ seq: null, hash: null });
        opened();
        await done;
      },
    );
    await ready;
    try {
      await fn();
    } finally {
      finish();
      await holder;
    }
  }

  beforeAll(async () => {
    const database = await getTestDatabase();
    if (!database) throw new Error("Docker is required for audit chain tests");
    base = database;
    db = await createRoleSeparatedDatabase(base);
    await runMigrations(db.ownerConnectionString);
    owner = postgres(db.ownerConnectionString, { max: 1, onnotice: () => {} });
  }, 60000);
  afterAll(async () => {
    if (owner) await owner.end();
    if (db) await db.close();
    if (base) await base.close();
  });

  it("does not block other audited writes while a transaction is still working", async () => {
    const org = await newOrg();
    await whileOpen(org, "test.long", async () => {
      // Before 0080 this waited for the open transaction (lock_timeout).
      await insert(org, "test.short");
    });
    expect(await verify(org)).toEqual([]);
    const rows = await withTenant(
      db.appSql,
      { organizationId: org },
      (tx) => tx<{ action: string; seq: number }[]>`
        SELECT action, chain_seq::int AS seq FROM audit_log ORDER BY chain_seq`,
    );
    // Commit order decides the chain order.
    expect(rows).toEqual([
      { action: "test.short", seq: 1 },
      { action: "test.long", seq: 2 },
    ]);
  });

  it("verifies without taking the organization's write lock", async () => {
    const org = await newOrg();
    await insert(org, "test.before");
    await withTenant(db.appSql, { organizationId: org }, async (tx) => {
      expect(await tx`SELECT * FROM librehr_verify_audit_chain()`).toEqual([]);
      // Still inside the verifying transaction: a write commits at once.
      await insert(org, "test.during");
    });
    expect(await verify(org)).toEqual([]);
  });

  it("links a transaction's entries for several organizations in order", async () => {
    const [first, second] = [await newOrg(), await newOrg()].sort() as [
      string,
      string,
    ];
    await withTenant(db.appSql, { organizationId: first }, async (tx) => {
      await tx`INSERT INTO audit_log (action) VALUES ('test.first')`;
      await tx`SELECT set_config('app.current_org', ${second}, true)`;
      await tx`INSERT INTO audit_log (action) VALUES ('test.second')`;
      await tx`SELECT set_config('app.current_org', ${first}, true)`;
      await tx`INSERT INTO audit_log (action) VALUES ('test.first.again')`;
    });
    expect(await verify(first)).toEqual([]);
    expect(await verify(second)).toEqual([]);
  });

  it("does not deadlock two transactions that insert in opposite organization order", async () => {
    const [low, high] = [await newOrg(), await newOrg()].sort() as [
      string,
      string,
    ];
    const writeBoth = async (
      tx: Parameters<Parameters<typeof withTenant>[2]>[0],
      order: readonly [string, string],
    ) => {
      for (const org of order) {
        await tx`SELECT set_config('app.current_org', ${org}, true)`;
        await tx`INSERT INTO audit_log (action) VALUES ('test.cross')`;
      }
      await tx`SELECT set_config('app.current_org', ${order[0]}, true)`;
    };
    const waitingForLock = async () => {
      for (let i = 0; i < 500; i++) {
        const [row] = await owner<{ waiting: number }[]>`
          SELECT count(*)::int AS waiting FROM pg_locks
          WHERE locktype = 'advisory' AND NOT granted`;
        if (row && row.waiting > 0) return;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      throw new Error("the committing transaction never waited for a lock");
    };

    // The second transaction wrote low then high and already holds low's
    // audit lock, as it does while it links low at commit.
    let ready!: () => void;
    const holding = new Promise<void>((resolve) => (ready = resolve));
    let go!: () => void;
    const released = new Promise<void>((resolve) => (go = resolve));
    const second = withTenant(
      db.appSql,
      { organizationId: low },
      async (tx) => {
        await writeBoth(tx, [low, high]);
        await tx`SELECT pg_advisory_xact_lock(hashtextextended('librehr-audit:' || ${low}, 0))`;
        ready();
        await released;
      },
    );
    await holding;
    // The first wrote high then low. Linking in insertion order took high's
    // lock and then waited for low, while the second waited for high.
    const first = withTenant(db.appSql, { organizationId: high }, (tx) =>
      writeBoth(tx, [high, low]),
    );
    await waitingForLock();
    go();
    await expect(Promise.all([first, second])).resolves.toBeDefined();
    expect(await verify(low)).toEqual([]);
    expect(await verify(high)).toEqual([]);
  });

  it("vacuums audit_log more often than the default (0086)", async () => {
    // Every entry leaves one dead tuple once the commit-time link updates it.
    const [row] = await owner<{ options: string[] }[]>`
      SELECT reloptions AS options FROM pg_class
      WHERE oid = 'public.audit_log'::regclass`;
    expect(row?.options).toEqual(
      expect.arrayContaining([
        "autovacuum_vacuum_scale_factor=0.02",
        "autovacuum_vacuum_threshold=1000",
      ]),
    );
  });

  it("verifies seq windows and reports a break at a window boundary", async () => {
    const org = await newOrg();
    for (let i = 0; i < 5; i++) await insert(org, `test.window.${i}`);
    const range = (after: number, limit: number) =>
      withTenant(
        db.appSql,
        { organizationId: org },
        (tx) =>
          tx`SELECT * FROM librehr_verify_audit_chain_range(${after}, ${limit})`,
      );
    expect(await range(0, 2)).toEqual([]);
    expect(await range(2, 2)).toEqual([]);
    expect(await range(4, 2)).toEqual([]);
    const [state] = await withTenant(
      db.appSql,
      { organizationId: org },
      (tx) => tx<
        {
          headSeq: string;
          headHash: string;
          hashAtSeq: string;
          unlinked: string;
        }[]
      >`SELECT head_seq AS "headSeq", head_hash AS "headHash",
          hash_at_seq AS "hashAtSeq", unlinked FROM librehr_audit_chain_state(3)`,
    );
    expect(state).toMatchObject({ headSeq: "5", unlinked: "0" });
    expect(state?.hashAtSeq).toMatch(/^[0-9a-f]{64}$/);

    await withTenant(db.adminSql, { organizationId: org }, async (tx) => {
      await tx`UPDATE audit_chain_links SET hash = 'forged'
        WHERE organization_id = ${org} AND seq = 2`;
    });
    // Seq 2 itself now mismatches its row; seq 3 no longer follows it, even
    // when the window starts right after the forged link.
    expect(await range(0, 2)).toEqual([{ seq: "2", problem: "row_mismatch" }]);
    expect(await range(2, 2)).toEqual([{ seq: "3", problem: "broken_link" }]);
    await expect(range(-1, 2)).rejects.toThrow(/invalid verification window/);
  });

  it("keeps chain columns closed to every other update", async () => {
    const org = await newOrg();
    await insert(org, "test.guarded");
    // The runtime role has no UPDATE privilege, flag or not.
    await expect(
      withTenant(db.appSql, { organizationId: org }, async (tx) => {
        await tx`SELECT set_config('librehr.audit_link', 'on', true)`;
        await tx`UPDATE audit_log SET hash = 'x'`;
      }),
    ).rejects.toThrow(/permission denied/);
    // The owner cannot relink a linked row, nor touch other columns.
    for (const statement of [
      "UPDATE audit_log SET hash = 'x', chain_seq = 99",
      "UPDATE audit_log SET action = 'test.changed'",
    ]) {
      await expect(
        withTenant(owner, { organizationId: org }, async (tx) => {
          await tx`SELECT set_config('librehr.audit_link', 'on', true)`;
          await tx.unsafe(statement);
        }),
      ).rejects.toThrow(/append-only/);
    }
    // A caller cannot preset chain values on insert.
    await withTenant(db.appSql, { organizationId: org }, async (tx) => {
      await tx`INSERT INTO audit_log (action, chain_seq, prev_hash, hash)
        VALUES ('test.preset', 1000, 'p', 'h')`;
    });
    expect(await verify(org)).toEqual([]);
  });
});
