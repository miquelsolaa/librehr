import crypto from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import postgres, { type Sql } from "postgres";
import { getTestDatabase, type TestDatabase } from "@librehr/testing";
import { runMigrations } from "@librehr/db/migrate";
import {
  configureEnvelopeKeys,
  WebhookRepository,
  withTenant,
} from "@librehr/db";
import { runCryptoRewrap } from "../src/lib/crypto-rewrap.js";

// SEC-5 (D-7): a webhook signing secret stored in plaintext before the
// migration is read unchanged, and the operator rewrap seals it in place. A
// second run changes nothing.
describe("webhook signing secrets are sealed by the rewrap (SEC-5)", () => {
  let db: TestDatabase;
  let owner: Sql;
  let app: Sql;
  const repo = new WebhookRepository();
  const org = "e5000000-0000-0000-0000-00000000000a";
  const user = "e5000000-0000-0000-0000-0000000000a1";
  const hook = "e5000000-0000-0000-0000-0000000000b1";
  const legacy = "whsec_legacy_plaintext_secret";

  beforeAll(async () => {
    const database = await getTestDatabase();
    if (!database) throw new Error("Docker is required for integration tests");
    db = database;
    await runMigrations(db.connectionString);
    owner = postgres(db.connectionString, { max: 2, onnotice: () => {} });
    app = await db.appSql();
    configureEnvelopeKeys({
      active: { id: "k1", key: crypto.randomBytes(32).toString("base64") },
    });
    await db.sql`INSERT INTO organizations (id, name, slug)
      VALUES (${org}, 'Webhook rewrap', 'webhook-rewrap')`;
    await db.sql`INSERT INTO users (id, email, name)
      VALUES (${user}, 'webhook-rewrap@example.invalid', 'Rewrap')`;
    await db.sql`INSERT INTO webhooks (id, organization_id, name, url, secret, events)
      VALUES (${hook}, ${org}, 'Legacy', 'https://hooks.example.com/x',
        ${legacy}, '[]'::jsonb)`;
  }, 120000);

  afterAll(async () => {
    configureEnvelopeKeys(undefined);
    if (owner) await owner.end();
    if (app) await app.end();
    if (db) await db.close();
  });

  const storedSecret = async () =>
    (
      await db.sql<{ secret: string }[]>`
        SELECT secret FROM webhooks WHERE id = ${hook}`
    )[0]?.secret ?? "";

  it("reads a legacy plaintext secret before and after the rewrap", async () => {
    const before = await withTenant(app, { organizationId: org }, (tx) =>
      repo.getById(tx, hook),
    );
    expect(before?.secret).toBe(legacy);
    expect(await storedSecret()).toBe(legacy);
  });

  it("seals the stored secret, and a second run leaves it alone", async () => {
    const logger = { info: () => {}, warn: () => {} };
    const first = await runCryptoRewrap(owner, {
      dryRun: false,
      logger,
      storage: null,
    });
    expect(first.failed).toBe(0);
    expect(first.counts["webhooks.secret"]?.rewrapped).toBe(1);

    const sealed = await storedSecret();
    expect(sealed).not.toContain("whsec_");
    expect((JSON.parse(sealed) as { v?: number }).v).toBe(2);

    const after = await withTenant(app, { organizationId: org }, (tx) =>
      repo.getById(tx, hook),
    );
    expect(after?.secret).toBe(legacy);

    const second = await runCryptoRewrap(owner, {
      dryRun: false,
      logger,
      storage: null,
    });
    expect(second.counts["webhooks.secret"]?.rewrapped).toBe(0);
    expect(await storedSecret()).toBe(sealed);
  });
});
