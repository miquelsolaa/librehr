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
import { insertWebhookFixture } from "../test-support/webhook-fixtures.js";

// ADM-006, migration 0079: the API queues deliveries (INSERT only), the
// worker reads and updates them inside one organization's RLS context, and
// only the two SECURITY DEFINER functions cross organizations.
describe("webhook delivery outbox RLS (migration 0079)", () => {
  let base: TestDatabase;
  let db: RoleSeparatedDatabase;
  const orgA = randomUUID();
  const orgB = randomUUID();
  const hookA = randomUUID();
  const hookB = randomUUID();

  const queue = (org: string, hook: string) =>
    withTenant(db.appSql, { organizationId: org }, async (tx) => {
      await tx`INSERT INTO webhook_delivery_outbox (webhook_id, event, payload)
        VALUES (${hook}, 'employee.created', '{"employeeId":"x"}'::jsonb)`;
    });

  const workerRows = (org: string) =>
    withTenant(
      db.workerSql,
      { organizationId: org },
      (tx) =>
        tx<
          { organization_id: string; webhook_id: string }[]
        >`SELECT organization_id, webhook_id FROM webhook_delivery_outbox`,
    );

  beforeAll(async () => {
    const database = await getTestDatabase();
    if (!database) throw new Error("Docker is required");
    base = database;
    db = await createRoleSeparatedDatabase(base);
    await runMigrations(db.ownerConnectionString);
    for (const [org, hook] of [
      [orgA, hookA],
      [orgB, hookB],
    ] as const) {
      await db.adminSql`INSERT INTO organizations (id, name, slug, timezone)
        VALUES (${org}, 'Hooks', ${org}, 'Europe/Madrid')`;
      await insertWebhookFixture(db.adminSql, {
        organizationId: org,
        id: hook,
        url: "https://hooks.example.com",
        events: ["employee.created"],
      });
    }
  }, 120000);

  afterAll(async () => {
    if (db) await db.close();
    if (base) await base.close();
  });

  it("enables and forces row-level security", async () => {
    const [row] = await db.adminSql<
      { enabled: boolean; forced: boolean }[]
    >`SELECT relrowsecurity AS enabled, relforcerowsecurity AS forced
      FROM pg_class WHERE oid = 'public.webhook_delivery_outbox'::regclass`;
    expect(row).toEqual({ enabled: true, forced: true });
  });

  it("lets the API role queue but never read, change or remove deliveries", async () => {
    await queue(orgA, hookA);
    const [grants] = await db.adminSql<
      { ins: boolean; sel: boolean; upd: boolean; del: boolean }[]
    >`SELECT has_table_privilege('librehr_app', 'webhook_delivery_outbox', 'INSERT') AS ins,
        has_table_privilege('librehr_app', 'webhook_delivery_outbox', 'SELECT') AS sel,
        has_table_privilege('librehr_app', 'webhook_delivery_outbox', 'UPDATE') AS upd,
        has_table_privilege('librehr_app', 'webhook_delivery_outbox', 'DELETE') AS del`;
    expect(grants).toEqual({ ins: true, sel: false, upd: false, del: false });
  });

  it("refuses a row for another organization from the API role", async () => {
    await expect(
      withTenant(db.appSql, { organizationId: orgA }, async (tx) => {
        await tx`INSERT INTO webhook_delivery_outbox (organization_id, webhook_id, event, payload)
          VALUES (${orgB}, ${hookB}, 'employee.created', '{}'::jsonb)`;
      }),
    ).rejects.toThrow(/row-level security/);
  });

  it("shows the worker only the current organization's rows", async () => {
    await queue(orgB, hookB);
    expect((await workerRows(orgA)).map((r) => r.organization_id)).toEqual([
      orgA,
    ]);
    expect((await workerRows(orgB)).map((r) => r.organization_id)).toEqual([
      orgB,
    ]);
    const updated = await withTenant(
      db.workerSql,
      { organizationId: orgA },
      (tx) =>
        tx`UPDATE webhook_delivery_outbox SET attempts = 99 WHERE organization_id = ${orgB}`,
    );
    expect(updated.count).toBe(0);
    const outside = await db.workerSql`SELECT id FROM webhook_delivery_outbox`;
    expect(outside).toHaveLength(0);
  });

  it("lists due deliveries across organizations only through the function", async () => {
    const due = await db.workerSql<
      { organization_id: string }[]
    >`SELECT * FROM librehr_due_webhook_deliveries(10)`;
    expect(new Set(due.map((d) => d.organization_id))).toEqual(
      new Set([orgA, orgB]),
    );
    // The flag the function sets does not leak into the session.
    expect(await db.workerSql`SELECT id FROM webhook_delivery_outbox`).toEqual(
      [],
    );
  });

  it("purges only finished rows completed before the cutoff", async () => {
    await withTenant(db.workerSql, { organizationId: orgA }, async (tx) => {
      await tx`UPDATE webhook_delivery_outbox SET status = 'delivered',
        completed_at = now() - interval '10 days'`;
    });
    const [purged] = await db.workerSql<
      { n: number }[]
    >`SELECT librehr_purge_webhook_deliveries(now() - interval '7 days') AS n`;
    expect(purged?.n).toBe(1);
    expect(await workerRows(orgA)).toHaveLength(0);
    expect(await workerRows(orgB)).toHaveLength(1);
  });

  it("drops a webhook's deliveries when the webhook is deleted", async () => {
    await withTenant(db.appSql, { organizationId: orgB }, async (tx) => {
      await tx`DELETE FROM webhooks WHERE id = ${hookB}`;
    });
    expect(await workerRows(orgB)).toHaveLength(0);
  });

  it("restores worker grants for a role provisioned after migration", async () => {
    await db.adminSql`REVOKE ALL ON webhook_delivery_outbox FROM librehr_worker`;
    await db.adminSql`REVOKE EXECUTE ON FUNCTION librehr_due_webhook_deliveries(integer) FROM librehr_worker`;
    await db.adminSql`SELECT librehr_grant_worker_privileges()`;
    const [row] = await db.adminSql<
      { table_ok: boolean; due_ok: boolean; purge_ok: boolean }[]
    >`SELECT has_table_privilege('librehr_worker', 'webhook_delivery_outbox', 'SELECT,UPDATE') AS table_ok,
        has_function_privilege('librehr_worker', 'librehr_due_webhook_deliveries(integer)', 'EXECUTE') AS due_ok,
        has_function_privilege('librehr_worker', 'librehr_purge_webhook_deliveries(timestamptz)', 'EXECUTE') AS purge_ok`;
    expect(row).toEqual({ table_ok: true, due_ok: true, purge_ok: true });
  });
});
