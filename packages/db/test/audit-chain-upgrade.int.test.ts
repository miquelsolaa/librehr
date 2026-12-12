import { readFile, readdir } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";
import postgres from "postgres";
import { afterAll, describe, expect, it } from "vitest";
import {
  createRoleSeparatedDatabase,
  getTestDatabase,
  type RoleSeparatedDatabase,
  type TestDatabase,
} from "@librehr/testing";
import { withTenant } from "../src/with-tenant.js";

describe("ADM-002 populated database upgrade", () => {
  let base: TestDatabase;
  let db: RoleSeparatedDatabase;
  afterAll(async () => {
    if (db) await db.close();
    if (base) await base.close();
  });

  it("backfills existing entries in deterministic tenant order", async () => {
    const database = await getTestDatabase();
    if (!database)
      throw new Error("Docker is required for audit upgrade tests");
    base = database;
    db = await createRoleSeparatedDatabase(base);
    const owner = postgres(db.ownerConnectionString, {
      max: 1,
      onnotice: () => {},
    });
    try {
      const directory = path.resolve("migrations");
      const migrations = (await readdir(directory))
        .filter((file) => file.endsWith(".sql"))
        .sort();
      for (const migration of migrations.filter(
        (file) => file < "0077_notice_email_outbox.sql",
      )) {
        const source = await readFile(path.join(directory, migration), "utf8");
        await owner.begin((tx) => tx.unsafe(source));
      }
      await owner`CREATE TABLE public.librehr_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`;
      const noticeMigration = await readFile(
        path.join(directory, "0077_notice_email_outbox.sql"),
        "utf8",
      );
      await db.adminSql.begin((tx) => tx.unsafe(noticeMigration));
      const org = randomUUID();
      await db.adminSql`INSERT INTO organizations (id, name, slug) VALUES (${org}, ${org}, ${org})`;
      await withTenant(db.appSql, { organizationId: org }, async (tx) => {
        await tx`INSERT INTO audit_log (action, resource_type, created_at) VALUES
          ('later', 'test', '2020-02-01'), ('earlier', 'test', '2020-01-01')`;
      });
      const source = await readFile(
        path.join(directory, "0078_audit_log_hash_chain.sql"),
        "utf8",
      );
      await db.adminSql.begin((tx) => tx.unsafe(source));
      const objectOwners = await db.adminSql<{ name: string; owner: string }[]>`
        SELECT 'outbox' AS name, pg_get_userbyid(relowner) AS owner
        FROM pg_class WHERE oid = 'public.notice_email_outbox'::regclass
        UNION ALL
        SELECT p.proname, pg_get_userbyid(p.proowner)
        FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public' AND p.proname IN
          ('librehr_audit_hash', 'librehr_audit_append', 'librehr_audit_purge_link',
           'librehr_verify_audit_chain', 'librehr_due_notice_emails')`;
      expect(objectOwners).toHaveLength(6);
      expect(objectOwners.every((row) => row.owner === "librehr_owner")).toBe(
        true,
      );
      await withTenant(db.appSql, { organizationId: org }, async (tx) => {
        await tx`INSERT INTO notice_email_outbox (recipient, payload)
          VALUES ('fixture@example.invalid', '{}'::jsonb)`;
      });
      const due =
        await db.workerSql`SELECT * FROM public.librehr_due_notice_emails(10)`;
      expect(due).toHaveLength(1);
      expect(due[0]?.["organization_id"]).toBe(org);
      await withTenant(db.appSql, { organizationId: org }, async (tx) => {
        expect(await tx`SELECT * FROM librehr_verify_audit_chain()`).toEqual(
          [],
        );
        const rows = await tx<{ action: string; seq: number }[]>`
          SELECT action, chain_seq::int AS seq FROM audit_log ORDER BY chain_seq`;
        expect(rows).toEqual([
          { action: "earlier", seq: 1 },
          { action: "later", seq: 2 },
        ]);
        await tx`INSERT INTO audit_log (action, resource_type) VALUES ('new', 'test')`;
        expect(await tx`SELECT * FROM librehr_verify_audit_chain()`).toEqual(
          [],
        );
      });
    } finally {
      await owner.end();
    }
  }, 60000);
});
