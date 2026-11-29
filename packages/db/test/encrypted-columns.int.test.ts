import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql } from "postgres";
import { getTestDatabase, type TestDatabase } from "@librehr/testing";
import { runMigrations } from "../src/migrate.js";
import { withTenant } from "../src/with-tenant.js";
import { encryptEnvelope, EnvelopeError } from "../src/crypto/envelope.js";
import { EncryptedColumnError } from "../src/crypto/encrypted-columns.js";
import { EmployeeRepository } from "../src/repositories/employee.repository.js";
import { toDataSubjectEmployee } from "../src/repositories/dsr.repository.js";
import { SsoRepository } from "../src/repositories/sso.repository.js";
import { UserRepository } from "../src/repositories/user.repository.js";

// EMP-004: encrypted columns are bound to their row and column (AAD), so a
// ciphertext copied elsewhere no longer decrypts. Run as librehr_app, under
// RLS, like the API.
describe("encrypted columns are bound to their row (EMP-004)", () => {
  let db: TestDatabase;
  let app: Sql;
  const employees = new EmployeeRepository();
  const sso = new SsoRepository();
  const users = new UserRepository();

  const orgA = "ec000000-0000-0000-0000-00000000000a";
  const orgB = "ec000000-0000-0000-0000-00000000000b";
  const userA = "ec000000-0000-0000-0000-0000000000a1";
  const userB = "ec000000-0000-0000-0000-0000000000b1";

  const inA = <T>(fn: Parameters<typeof withTenant<T>>[2]) =>
    withTenant(app, { organizationId: orgA }, fn);
  const inB = <T>(fn: Parameters<typeof withTenant<T>>[2]) =>
    withTenant(app, { organizationId: orgB }, fn);

  const version = (stored: string | null | undefined) =>
    stored ? ((JSON.parse(stored) as { v?: number }).v ?? 1) : null;

  async function failure(run: () => Promise<unknown>): Promise<unknown> {
    try {
      await run();
    } catch (err) {
      return err;
    }
    throw new Error("expected the read to fail");
  }

  beforeAll(async () => {
    const database = await getTestDatabase();
    if (!database) throw new Error("Docker is required for integration tests");
    db = database;
    await runMigrations(db.connectionString);
    app = await db.appSql();
    await db.sql`INSERT INTO organizations (id, name, slug) VALUES
      (${orgA}, 'Org A', 'enc-cols-a'), (${orgB}, 'Org B', 'enc-cols-b')
      ON CONFLICT (id) DO NOTHING`;
    await db.sql`INSERT INTO users (id, email, name) VALUES
      (${userA}, 'enc-a@example.test', 'A'), (${userB}, 'enc-b@example.test', 'B')
      ON CONFLICT (id) DO NOTHING`;
  }, 120000);

  afterAll(async () => {
    if (db) await db.close();
  });

  describe("employees.national_id and iban", () => {
    it("writes version 2 envelopes on create and update, and reads them back", async () => {
      const created = await inA((tx) =>
        employees.create(tx, {
          firstName: "Ada",
          lastName: "Puig",
          email: "ada.enc@example.test",
          nationalId: "12345678Z",
          iban: "ES9121000418450200051332",
        }),
      );
      expect(version(created.nationalIdEncrypted)).toBe(2);
      expect(version(created.ibanEncrypted)).toBe(2);
      expect(
        await inA((tx) =>
          employees.revealSensitiveField(tx, created.id, "nationalId"),
        ),
      ).toBe("12345678Z");
      expect(
        await inA((tx) =>
          employees.revealSensitiveField(tx, created.id, "iban"),
        ),
      ).toBe("ES9121000418450200051332");

      const updated = await inA((tx) =>
        employees.update(tx, created.id, { iban: "ES7921000813610123456789" }),
      );
      expect(version(updated.ibanEncrypted)).toBe(2);
      expect(
        await inA((tx) =>
          employees.revealSensitiveField(tx, created.id, "iban"),
        ),
      ).toBe("ES7921000813610123456789");

      // DSR export (ADM-004) decrypts with the same context.
      const subject = toDataSubjectEmployee(updated);
      expect(subject.nationalId).toBe("12345678Z");
      expect(subject.iban).toBe("ES7921000813610123456789");
    });

    it("refuses a national id copied into another employee's row", async () => {
      const [victim, other] = await inA(async (tx) => [
        await employees.create(tx, {
          firstName: "Vic",
          lastName: "Tim",
          email: "vic.enc@example.test",
          nationalId: "87654321X",
        }),
        await employees.create(tx, {
          firstName: "Oth",
          lastName: "Er",
          email: "oth.enc@example.test",
        }),
      ]);
      await db.sql`UPDATE employees
        SET national_id_encrypted = ${victim.nationalIdEncrypted}
        WHERE id = ${other.id}`;

      const err = await failure(() =>
        inA((tx) => employees.revealSensitiveField(tx, other.id, "nationalId")),
      );
      expect(err).toBeInstanceOf(EncryptedColumnError);
      expect(err).toBeInstanceOf(EnvelopeError);
      const columnErr = err as EncryptedColumnError;
      expect(columnErr.code).toBe("ENVELOPE_AUTH_FAILED");
      expect(columnErr.table).toBe("employees");
      expect(columnErr.column).toBe("national_id_encrypted");
      expect(columnErr.rowId).toBe(other.id);
      expect(columnErr.message).not.toContain("87654321X");

      // The DSR export refuses it too instead of exporting someone else's id.
      const otherProfile = await inA((tx) => employees.findById(tx, other.id));
      expect(() => toDataSubjectEmployee(otherProfile!)).toThrow(
        EncryptedColumnError,
      );
    });

    it("refuses an iban moved into the national id column of the same row", async () => {
      const emp = await inA((tx) =>
        employees.create(tx, {
          firstName: "Col",
          lastName: "Umn",
          email: "col.enc@example.test",
          iban: "ES9121000418450200051332",
        }),
      );
      await db.sql`UPDATE employees SET national_id_encrypted = iban_encrypted
        WHERE id = ${emp.id}`;
      expect(
        await failure(() =>
          inA((tx) => employees.revealSensitiveField(tx, emp.id, "nationalId")),
        ),
      ).toBeInstanceOf(EncryptedColumnError);
    });

    it("keeps reading version 1 rows written before AAD", async () => {
      const emp = await inA((tx) =>
        employees.create(tx, {
          firstName: "Leg",
          lastName: "Acy",
          email: "legacy.enc@example.test",
        }),
      );
      await db.sql`UPDATE employees
        SET national_id_encrypted = ${encryptEnvelope("11111111H")},
            iban_encrypted = ${encryptEnvelope("ES1000492352082414205416")}
        WHERE id = ${emp.id}`;
      expect(
        await inA((tx) =>
          employees.revealSensitiveField(tx, emp.id, "nationalId"),
        ),
      ).toBe("11111111H");
      const profile = await inA((tx) => employees.findById(tx, emp.id));
      expect(toDataSubjectEmployee(profile!).iban).toBe(
        "ES1000492352082414205416",
      );
    });
  });

  describe("sso_configurations.client_secret", () => {
    const save =
      (secret?: string) => (tx: Parameters<typeof sso.saveConfig>[0]) =>
        sso.saveConfig(tx, {
          provider: "generic_oidc",
          clientId: "librehr",
          ...(secret === undefined ? {} : { clientSecret: secret }),
          issuerUrl: "https://idp.example.invalid/realms/x",
          enabled: true,
          enforceSso: false,
          allowedDomains: ["example.test"],
        });
    const storedIn = async (org: string) => {
      const [row] = await db.sql<{ secret: string }[]>`
        SELECT client_secret AS secret FROM sso_configurations
        WHERE organization_id = ${org}`;
      return row!.secret;
    };

    it("writes version 2 and refuses a secret swapped between organizations", async () => {
      await inA(save("secret-of-a"));
      await inB(save("secret-of-b"));
      expect(version(await storedIn(orgA))).toBe(2);
      expect(await inA((tx) => sso.getClientSecret(tx))).toBe("secret-of-a");

      await db.sql`UPDATE sso_configurations SET client_secret = ${await storedIn(orgA)}
        WHERE organization_id = ${orgB}`;
      const err = await failure(() => inB((tx) => sso.getClientSecret(tx)));
      expect(err).toBeInstanceOf(EncryptedColumnError);
      expect((err as EncryptedColumnError).column).toBe("client_secret");
    });

    it("upgrades a kept version 1 secret to version 2 on save", async () => {
      await db.sql`UPDATE sso_configurations
        SET client_secret = ${encryptEnvelope("legacy-v1")}
        WHERE organization_id = ${orgA}`;
      expect(await inA((tx) => sso.getClientSecret(tx))).toBe("legacy-v1");
      await inA(save());
      expect(version(await storedIn(orgA))).toBe(2);
      expect(await inA((tx) => sso.getClientSecret(tx))).toBe("legacy-v1");
    });
  });

  describe("users.two_factor_secret", () => {
    it("enrols and verifies with version 2 secrets bound to the user", async () => {
      expect(
        await users.startTwoFactorSetup(
          app,
          userA,
          "JBSWY3DPEHPK3PXP",
          [],
          60_000,
        ),
      ).toBe(true);
      const pending = await users.findPendingTwoFactor(app, userA);
      expect(pending?.secret).toBe("JBSWY3DPEHPK3PXP");
      expect(version(pending?.setupId)).toBe(2);
      expect(
        await users.promotePendingTwoFactor(app, userA, pending!.setupId, 1),
      ).toBe(true);
      const row = await users.findById(app, userA);
      expect(row?.twoFactorSecret).toBe("JBSWY3DPEHPK3PXP");
    });

    it("refuses a secret copied to another user", async () => {
      await db.sql`UPDATE users SET two_factor_enabled = true,
        two_factor_secret = (SELECT two_factor_secret FROM users WHERE id = ${userA})
        WHERE id = ${userB}`;
      const err = await failure(() => users.findById(app, userB));
      expect(err).toBeInstanceOf(EncryptedColumnError);
      expect((err as EncryptedColumnError).rowId).toBe(userB);
    });

    it("re-encrypts a legacy plaintext secret as version 2", async () => {
      await db.sql`UPDATE users SET two_factor_secret = 'KRUGS4ZANFZSAYJA'
        WHERE id = ${userB}`;
      const legacy = await users.findById(app, userB);
      expect(legacy?.twoFactorSecretIsPlaintext).toBe(true);
      await users.reencryptTwoFactorSecret(app, userB, "KRUGS4ZANFZSAYJA");
      const [row] = await db.sql<{ s: string }[]>`
        SELECT two_factor_secret AS s FROM users WHERE id = ${userB}`;
      expect(version(row!.s)).toBe(2);
      expect((await users.findById(app, userB))?.twoFactorSecret).toBe(
        "KRUGS4ZANFZSAYJA",
      );
    });
  });
});
