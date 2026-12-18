import crypto from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import postgres, { type Sql } from "postgres";
import { getTestDatabase, type TestDatabase } from "@librehr/testing";
import { runMigrations } from "@librehr/db/migrate";
import {
  configureEnvelopeKeys,
  encryptEnvelope,
  encryptedColumnContext,
  EmployeeRepository,
  rewrapOrganization,
  sealColumn,
  sealEnvelope,
  SsoRepository,
  UserRepository,
  withTenant,
  type EncryptedColumnRef,
  type RewrapLogger,
} from "@librehr/db";
import { runCryptoRewrap } from "../src/lib/crypto-rewrap.js";

// EMP-004 (sec-db findings 5b, 5d): the operator rewrap command rewrites
// every version 1 envelope, every envelope under a rotated-out key and every
// legacy plaintext secret as version 2 under the active key, as the owner and
// one organization at a time under RLS.
describe("crypto rewrap command (EMP-004)", () => {
  let db: TestDatabase;
  let owner: Sql;
  let app: Sql;
  const employees = new EmployeeRepository();
  const sso = new SsoRepository();
  const users = new UserRepository();

  const oldKey = crypto.randomBytes(32);
  const newKey = crypto.randomBytes(32);

  const orgA = "c0000000-0000-0000-0000-00000000000a";
  const orgB = "c0000000-0000-0000-0000-00000000000b";
  const orgC = "c0000000-0000-0000-0000-00000000000c";
  const userId = "c0000000-0000-0000-0000-0000000000a1";

  const PLAIN = {
    nationalIdV1: "11111111H",
    ibanOldKey: "ES9121000418450200051332",
    nationalIdCurrent: "22222222J",
    ssoA: "sso-plaintext-secret-of-a",
    nationalIdB: "33333333P",
    ssoB: "sso-plaintext-secret-of-b",
    totp: "JBSWY3DPEHPK3PXP",
    totpPending: "KRUGS4ZANFZSAYJA",
  };

  let empA1 = "";
  let empA2 = "";
  let empB = "";

  const entries: Record<string, unknown>[] = [];
  const logger: RewrapLogger = {
    info: (e) => entries.push(e),
    warn: (e) => entries.push(e),
  };

  const envelope = (stored: string | null | undefined) =>
    JSON.parse(stored ?? "null") as { v?: number; keyId: string } | null;

  const employeeRef = (
    organizationId: string,
    rowId: string,
    column: "national_id_encrypted" | "iban_encrypted",
  ): EncryptedColumnRef => ({
    table: "employees",
    column,
    organizationId,
    rowId,
  });

  async function storedEmployee(id: string) {
    const [row] = await db.sql<
      { nationalId: string | null; iban: string | null }[]
    >`SELECT national_id_encrypted AS "nationalId", iban_encrypted AS iban
      FROM employees WHERE id = ${id}`;
    return row!;
  }
  async function storedSso(org: string) {
    const [row] = await db.sql<{ s: string }[]>`
      SELECT client_secret AS s FROM sso_configurations
      WHERE organization_id = ${org}`;
    return row!.s;
  }
  async function storedUser() {
    const [row] = await db.sql<{ s: string; p: string }[]>`
      SELECT two_factor_secret AS s, two_factor_pending_secret AS p
      FROM users WHERE id = ${userId}`;
    return row!;
  }
  async function snapshot() {
    return {
      a1: await storedEmployee(empA1),
      a2: await storedEmployee(empA2),
      b: await storedEmployee(empB),
      ssoA: await storedSso(orgA),
      ssoB: await storedSso(orgB),
      user: await storedUser(),
      audit:
        await db.sql`SELECT id FROM audit_log WHERE action = 'crypto.rewrap'`,
    };
  }

  async function newEmployee(org: string, email: string): Promise<string> {
    const created = await withTenant(app, { organizationId: org }, (tx) =>
      employees.create(tx, { firstName: "Rew", lastName: "Rap", email }),
    );
    return created.id;
  }

  async function saveSso(org: string, secret: string): Promise<void> {
    await withTenant(app, { organizationId: org }, (tx) =>
      sso.saveConfig(tx, {
        provider: "generic_oidc",
        clientId: "librehr",
        clientSecret: secret,
        issuerUrl: "https://idp.example.invalid/realms/x",
        enabled: true,
        enforceSso: false,
        allowedDomains: ["example.test"],
      }),
    );
    // Legacy row written before client secrets were encrypted.
    await db.sql`UPDATE sso_configurations SET client_secret = ${secret}
      WHERE organization_id = ${org}`;
  }

  beforeAll(async () => {
    const database = await getTestDatabase();
    if (!database) throw new Error("Docker is required for integration tests");
    db = database;
    await runMigrations(db.connectionString);
    app = await db.appSql();
    // The command connects with the migration (owner) URL.
    owner = postgres(db.connectionString, { max: 2, onnotice: () => {} });

    // Rotated: "k1" is the previous key, "k2" the active one.
    configureEnvelopeKeys({
      active: { id: "k2", key: newKey.toString("base64") },
      previous: [{ id: "k1", key: oldKey.toString("base64") }],
    });

    await db.sql`INSERT INTO organizations (id, name, slug) VALUES
      (${orgA}, 'Org A', 'rewrap-a'), (${orgB}, 'Org B', 'rewrap-b'),
      (${orgC}, 'Org C', 'rewrap-c')
      ON CONFLICT (id) DO NOTHING`;
    await db.sql`INSERT INTO users (id, email, name) VALUES
      (${userId}, 'rewrap-user@example.test', 'U') ON CONFLICT (id) DO NOTHING`;

    empA1 = await newEmployee(orgA, "a1.rewrap@example.test");
    empA2 = await newEmployee(orgA, "a2.rewrap@example.test");
    empB = await newEmployee(orgB, "b.rewrap@example.test");

    // A version 1 national id (no AAD) and a version 2 IBAN under the old key.
    await db.sql`UPDATE employees SET
      national_id_encrypted = ${encryptEnvelope(PLAIN.nationalIdV1, oldKey, "v1")},
      iban_encrypted = ${sealEnvelope(
        PLAIN.ibanOldKey,
        encryptedColumnContext(employeeRef(orgA, empA1, "iban_encrypted")),
        { key: oldKey, keyId: "k1" },
      )}
      WHERE id = ${empA1}`;
    // Already current: must be left byte for byte.
    await db.sql`UPDATE employees SET national_id_encrypted = ${sealColumn(
      PLAIN.nationalIdCurrent,
      employeeRef(orgA, empA2, "national_id_encrypted"),
    )} WHERE id = ${empA2}`;
    await db.sql`UPDATE employees SET national_id_encrypted = ${encryptEnvelope(
      PLAIN.nationalIdB,
      oldKey,
      "v1",
    )} WHERE id = ${empB}`;

    await saveSso(orgA, PLAIN.ssoA);
    await saveSso(orgB, PLAIN.ssoB);

    await db.sql`UPDATE users SET two_factor_enabled = true,
      two_factor_secret = ${PLAIN.totp},
      two_factor_pending_secret = ${encryptEnvelope(PLAIN.totpPending, oldKey, "v1")}
      WHERE id = ${userId}`;
  }, 120000);

  afterAll(async () => {
    configureEnvelopeKeys(undefined);
    if (owner) await owner.end();
    if (db) await db.close();
  });

  it("--dry-run decrypts and counts but writes nothing", async () => {
    const before = await snapshot();
    const result = await runCryptoRewrap(owner, {
      dryRun: true,
      logger,
      storage: null,
    });
    expect(result.failed).toBe(0);
    expect(result.counts["employees.national_id_encrypted"]).toMatchObject({
      rewrapped: 2,
      current: 1,
    });
    expect(result.counts["employees.iban_encrypted"]?.rewrapped).toBe(1);
    expect(result.counts["sso_configurations.client_secret"]?.rewrapped).toBe(
      2,
    );
    expect(result.counts["users.two_factor_secret"]?.rewrapped).toBe(1);
    expect(result.counts["users.two_factor_pending_secret"]?.rewrapped).toBe(1);
    expect(await snapshot()).toEqual(before);
  });

  it("rewraps one organization inside its own tenant context only", async () => {
    const before = await snapshot();
    await rewrapOrganization(owner, orgA, { logger });
    const after = await snapshot();
    expect(envelope(after.a1.nationalId)).toMatchObject({ v: 2, keyId: "k2" });
    expect(after.b).toEqual(before.b);
    expect(after.ssoB).toBe(before.ssoB);
    expect(after.user).toEqual(before.user);
  });

  it("leaves every value as version 2 under the active key, readable by the API", async () => {
    const before = await snapshot();
    const result = await runCryptoRewrap(owner, {
      dryRun: false,
      logger,
      storage: null,
    });
    expect(result.failed).toBe(0);
    const after = await snapshot();

    for (const stored of [
      after.a1.nationalId,
      after.a1.iban,
      after.a2.nationalId,
      after.b.nationalId,
      after.ssoA,
      after.ssoB,
      after.user.s,
      after.user.p,
    ]) {
      expect(envelope(stored)).toMatchObject({ v: 2, keyId: "k2" });
    }
    // Already current values were not touched.
    expect(after.a2).toEqual(before.a2);

    const inOrg = <T>(org: string, fn: Parameters<typeof withTenant<T>>[2]) =>
      withTenant(app, { organizationId: org }, fn);
    expect(
      await inOrg(orgA, (tx) =>
        employees.revealSensitiveField(tx, empA1, "nationalId"),
      ),
    ).toBe(PLAIN.nationalIdV1);
    expect(
      await inOrg(orgA, (tx) =>
        employees.revealSensitiveField(tx, empA1, "iban"),
      ),
    ).toBe(PLAIN.ibanOldKey);
    expect(
      await inOrg(orgB, (tx) =>
        employees.revealSensitiveField(tx, empB, "nationalId"),
      ),
    ).toBe(PLAIN.nationalIdB);
    expect(await inOrg(orgA, (tx) => sso.getClientSecret(tx))).toBe(PLAIN.ssoA);
    expect(await inOrg(orgB, (tx) => sso.getClientSecret(tx))).toBe(PLAIN.ssoB);
    const user = await users.findById(app, userId);
    expect(user?.twoFactorSecret).toBe(PLAIN.totp);
    expect(user?.twoFactorSecretIsPlaintext).toBe(false);

    // One audit entry per run and organization that had work (orgA's came
    // from the single-organization run above), with counts only.
    const audit = await db.sql<
      { organizationId: string; metadata: unknown }[]
    >`SELECT organization_id AS "organizationId", metadata FROM audit_log
      WHERE action = 'crypto.rewrap' ORDER BY created_at`;
    expect(audit.map((r) => r.organizationId).sort()).toEqual(
      [orgA, orgB].sort(),
    );
    for (const row of audit) {
      expect(JSON.stringify(row.metadata)).not.toMatch(/ES91|sso-plaintext/);
    }
  });

  it("is idempotent: a second run rewrites nothing", async () => {
    const before = await snapshot();
    const result = await runCryptoRewrap(owner, {
      dryRun: false,
      logger,
      storage: null,
    });
    expect(
      Object.values(result.counts).reduce((n, c) => n + c.rewrapped, 0),
    ).toBe(0);
    expect(await snapshot()).toEqual(before);
  });

  it("leaves a value it cannot decrypt unchanged and reports its row", async () => {
    const victim = await newEmployee(orgC, "c.rewrap@example.test");
    // A v1 value under a key that is not configured any more.
    const lost = encryptEnvelope("44444444A", crypto.randomBytes(32), "v1");
    await db.sql`UPDATE employees SET national_id_encrypted = ${lost}
      WHERE id = ${victim}`;
    const warnings: Record<string, unknown>[] = [];
    const counts = await rewrapOrganization(owner, orgC, {
      logger: { info: () => {}, warn: (e) => warnings.push(e) },
    });
    expect(counts["employees.national_id_encrypted"]?.failed).toBe(1);
    expect((await storedEmployee(victim)).nationalId).toBe(lost);
    expect(warnings).toEqual([
      expect.objectContaining({
        table: "employees",
        column: "national_id_encrypted",
        rowId: victim,
        code: "ENVELOPE_AUTH_FAILED",
      }),
    ]);
    entries.push(...warnings);
  });

  it("never logs a secret value", () => {
    const logged = JSON.stringify(entries);
    expect(entries.length).toBeGreaterThan(0);
    for (const value of [...Object.values(PLAIN), "44444444A"]) {
      expect(logged).not.toContain(value);
    }
    expect(logged).not.toContain(oldKey.toString("base64"));
    expect(logged).not.toContain(newKey.toString("base64"));
  });
});
