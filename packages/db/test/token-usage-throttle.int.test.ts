import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getTestDatabase, type TestDatabase } from "@librehr/testing";
import { runMigrations } from "../src/migrate.js";
import { withTenant } from "../src/with-tenant.js";
import {
  TOKEN_USAGE_WRITE_INTERVAL_SECONDS,
  TokenRepository,
} from "../src/repositories/token.repository.js";

/**
 * ADM-006: `last_used_at` is written at most once per interval per token, so
 * an integration polling the API does not cost one row write per request.
 */
describe("personal access token usage throttle", () => {
  let db: TestDatabase | null = null;
  const repo = new TokenRepository();
  const org = "c0000000-0000-0000-0000-00000000b001";
  const user = "c0000000-0000-0000-0000-00000000b002";
  let tokenId: string;

  const lastUsedAt = async (): Promise<Date | null> => {
    const [row] = await db!.sql<{ lastUsedAt: Date | null }[]>`
      SELECT last_used_at AS "lastUsedAt" FROM personal_access_tokens
      WHERE id = ${tokenId}
    `;
    return row!.lastUsedAt;
  };
  const record = () =>
    withTenant(db!.sql, { organizationId: org, userId: user }, (tx) =>
      repo.recordUsage(tx, tokenId),
    );

  beforeAll(async () => {
    db = await getTestDatabase();
    if (!db) return;
    await runMigrations(db.connectionString);
    await db.sql`INSERT INTO organizations (id, name, slug) VALUES (${org}, 'Tokens', 'token-usage-throttle')`;
    await db.sql`INSERT INTO users (id, email, name) VALUES (${user}, 'pat@token-usage.invalid', 'Pat')`;
    tokenId = await withTenant(
      db.sql,
      { organizationId: org, userId: user },
      async (tx) =>
        (await repo.createToken(tx, { userId: user, name: "ci", scopes: [] }))
          .token.id,
    );
  });

  afterAll(async () => {
    if (db) await db.close();
  });

  it("records the first use", async () => {
    if (!db) return;
    expect(await lastUsedAt()).toBeNull();
    expect(await record()).toBe(true);
    expect(await lastUsedAt()).toBeInstanceOf(Date);
  });

  it("does not write again inside the interval", async () => {
    if (!db) return;
    const before = await lastUsedAt();
    expect(await record()).toBe(false);
    expect(await lastUsedAt()).toEqual(before);
  });

  it("writes again once the interval has passed", async () => {
    if (!db) return;
    await db.sql`
      UPDATE personal_access_tokens
      SET last_used_at = now() - make_interval(secs => ${TOKEN_USAGE_WRITE_INTERVAL_SECONDS + 1})
      WHERE id = ${tokenId}
    `;
    const stale = await lastUsedAt();
    expect(await record()).toBe(true);
    expect((await lastUsedAt())!.getTime()).toBeGreaterThan(stale!.getTime());
  });
});
