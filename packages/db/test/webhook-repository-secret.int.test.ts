import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getTestDatabase, type TestDatabase } from "@librehr/testing";
import { EncryptedColumnError } from "../src/crypto/encrypted-columns.js";
import { runMigrations } from "../src/migrate.js";
import { WebhookRepository } from "../src/repositories/webhook.repository.js";
import { withTenant } from "../src/with-tenant.js";
import { insertWebhookFixture } from "../test-support/webhook-fixtures.js";

// SEC-5, ADM-006: a webhook signing secret is only ever read as a sealed
// envelope. A stored value that is not one is refused, never used as the
// HMAC key as is.
describe("webhook repository signing secrets", () => {
  let db: TestDatabase;
  const org = randomUUID();
  const repo = new WebhookRepository();

  const inOrg = <T>(fn: Parameters<typeof withTenant<T>>[2]) =>
    withTenant(db.sql, { organizationId: org }, fn);

  beforeAll(async () => {
    const database = await getTestDatabase();
    if (!database) throw new Error("Docker is required for this suite");
    db = database;
    await runMigrations(db.connectionString);
    await db.sql`INSERT INTO organizations (id, name, slug)
      VALUES (${org}, 'Hooks', ${`hooks-${org.slice(0, 8)}`})`;
  }, 120000);

  afterAll(async () => {
    if (db) await db.close();
  });

  it("opens a sealed secret", async () => {
    const { id, secret } = await insertWebhookFixture(db.sql, {
      organizationId: org,
      events: ["employee.created"],
    });
    expect((await inOrg((tx) => repo.getById(tx, id)))?.secret).toBe(secret);
    const target = await inOrg((tx) => repo.getForDelivery(tx, id));
    expect(target?.openSecret()).toBe(secret);
  });

  it("refuses a secret stored unsealed instead of reading it as plaintext", async () => {
    const id = randomUUID();
    await db.sql`INSERT INTO webhooks (id, organization_id, name, url, secret, events)
      VALUES (${id}, ${org}, 'Unsealed', 'https://hooks.example.com',
        'whsec_plain', '["employee.created"]'::jsonb)`;
    await expect(inOrg((tx) => repo.getById(tx, id))).rejects.toBeInstanceOf(
      EncryptedColumnError,
    );
    const target = await inOrg((tx) => repo.getForDelivery(tx, id));
    expect(() => target?.openSecret()).toThrow(EncryptedColumnError);
  });
});
