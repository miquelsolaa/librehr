import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getTestDatabase, type TestDatabase } from "@librehr/testing";
import { runMigrations } from "../src/migrate.js";

// Migration 0075: indexes for the audit log list (ADM-002) and the
// notification bell (NOT-002). Nothing that existed before is dropped.
describe("audit_log and notifications indexes (0075)", () => {
  let db: TestDatabase;

  beforeAll(async () => {
    const database = await getTestDatabase();
    if (!database) throw new Error("Docker is required for this suite");
    db = database;
    await runMigrations(db.connectionString);
  }, 60000);

  afterAll(async () => {
    if (db) await db.close();
  });

  const definitions = async (table: string) => {
    const rows = await db.sql<{ indexname: string; indexdef: string }[]>`
      SELECT indexname, indexdef FROM pg_indexes
      WHERE schemaname = 'public' AND tablename = ${table}`;
    return new Map(rows.map((row) => [row.indexname, row.indexdef]));
  };

  it("adds the audit log indexes and keeps the old ones", async () => {
    const indexes = await definitions("audit_log");
    expect(indexes.get("audit_log_org_created_id_idx")).toBe(
      "CREATE INDEX audit_log_org_created_id_idx ON public.audit_log USING btree (organization_id, created_at DESC, id DESC)",
    );
    expect(indexes.get("audit_log_org_resource_idx")).toBe(
      "CREATE INDEX audit_log_org_resource_idx ON public.audit_log USING btree (organization_id, resource_type, resource_id)",
    );
    for (const kept of [
      "audit_log_org_idx",
      "audit_log_created_idx",
      "audit_log_entity_idx",
    ]) {
      expect(indexes.has(kept), kept).toBe(true);
    }
  });

  it("adds the notifications index and keeps the old ones", async () => {
    const indexes = await definitions("notifications");
    expect(indexes.get("notifications_user_created_idx")).toBe(
      "CREATE INDEX notifications_user_created_idx ON public.notifications USING btree (user_id, created_at)",
    );
    expect(indexes.has("notifications_org_user_idx")).toBe(true);
    expect(indexes.has("notifications_read_idx")).toBe(true);
  });
});
