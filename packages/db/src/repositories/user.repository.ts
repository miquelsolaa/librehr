import type { Sql } from "postgres";
import type { TenantTx } from "../with-tenant.js";
import {
  openColumn,
  sealColumn,
  type EncryptedColumnRef,
} from "../crypto/encrypted-columns.js";
import { hashBearerToken } from "../crypto/token-hash.js";

export interface UserRow {
  id: string;
  email: string;
  name: string;
  emailVerified: boolean;
  twoFactorEnabled: boolean;
  /** Decrypted TOTP secret (AUTH-003); stored envelope-encrypted. */
  twoFactorSecret?: string | null | undefined;
  /** Stored representation used to bind session issuance to the verified factor. */
  twoFactorStoredSecret?: string | null | undefined;
  /**
   * True when the stored secret predates encryption (plaintext). Callers
   * re-encrypt it with `reencryptTwoFactorSecret` after the next successful
   * verification; see `isEncryptedSecret`.
   */
  twoFactorSecretIsPlaintext?: boolean | undefined;
  twoFactorRecoveryCodes?: string[] | null | undefined;
}

type RawUserRow = Omit<
  UserRow,
  "twoFactorSecretIsPlaintext" | "twoFactorStoredSecret"
>;

/**
 * Envelope payloads are JSON objects; a Base32 TOTP secret never starts with
 * "{". Secrets written before encryption was introduced are re-encrypted
 * lazily, because the master key lives in the application and cannot be used
 * from a SQL migration.
 */
function isEncryptedSecret(value: string): boolean {
  return value.trimStart().startsWith("{");
}

// The pending and active secrets share this context: enabling 2FA copies the
// pending ciphertext to the active column (see encrypted-columns.ts).
function twoFactorSecretRef(userId: string): EncryptedColumnRef {
  return { table: "users", column: "two_factor_secret", rowId: userId };
}

function decodeRow(row: RawUserRow | undefined): UserRow | null {
  if (!row) return null;
  const stored = row.twoFactorSecret;
  if (!stored)
    return {
      ...row,
      twoFactorStoredSecret: stored,
      twoFactorSecretIsPlaintext: false,
    };
  if (isEncryptedSecret(stored)) {
    return {
      ...row,
      twoFactorSecret: openColumn(stored, twoFactorSecretRef(row.id)),
      twoFactorStoredSecret: stored,
      twoFactorSecretIsPlaintext: false,
    };
  }
  return {
    ...row,
    twoFactorStoredSecret: stored,
    twoFactorSecretIsPlaintext: true,
  };
}

export class UserRepository {
  /**
   * Active members of the tenant (membership not expired) as user id and role
   * only. Used to find who may decide a request, so no contact data is read.
   */
  async listActiveMemberRoles(
    tx: TenantTx,
  ): Promise<{ userId: string; role: string }[]> {
    const orgId = tx.__tenantContext.organizationId;
    return tx<{ userId: string; role: string }[]>`
      SELECT user_id AS "userId", role
      FROM memberships
      WHERE organization_id = ${orgId}
        AND (access_expires_at IS NULL OR access_expires_at > now())
    `;
  }

  async findById(tx: TenantTx | Sql, id: string): Promise<UserRow | null> {
    const rows = await tx<RawUserRow[]>`
      SELECT
        id,
        email,
        name,
        email_verified as "emailVerified",
        two_factor_enabled as "twoFactorEnabled",
        two_factor_secret as "twoFactorSecret",
        two_factor_recovery_codes as "twoFactorRecoveryCodes"
      FROM users
      WHERE id = ${id}
      LIMIT 1
    `;
    return decodeRow(rows[0]);
  }

  async findByEmail(
    tx: TenantTx | Sql,
    email: string,
  ): Promise<UserRow | null> {
    const rows = await tx<RawUserRow[]>`
      SELECT
        id,
        email,
        name,
        email_verified as "emailVerified",
        two_factor_enabled as "twoFactorEnabled",
        two_factor_secret as "twoFactorSecret",
        two_factor_recovery_codes as "twoFactorRecoveryCodes"
      FROM users
      WHERE email = ${email.trim().toLowerCase()}
      LIMIT 1
    `;
    return decodeRow(rows[0]);
  }

  /**
   * Stores a server-generated TOTP secret (envelope-encrypted) and hashed
   * recovery codes as a pending 2FA setup that expires after `ttlMs`,
   * replacing any earlier pending setup. Only while 2FA is off; returns false
   * otherwise.
   */
  async startTwoFactorSetup(
    tx: TenantTx | Sql,
    userId: string,
    secret: string,
    hashedRecoveryCodes: string[],
    ttlMs: number,
  ): Promise<boolean> {
    const rows = await tx<{ id: string }[]>`
      UPDATE users
      SET
        two_factor_pending_secret = ${sealColumn(secret, twoFactorSecretRef(userId))},
        two_factor_pending_recovery_codes = ${tx.json(hashedRecoveryCodes)},
        two_factor_pending_expires_at = now() + make_interval(secs => ${ttlMs / 1000}),
        updated_at = now()
      WHERE id = ${userId} AND two_factor_enabled = false
      RETURNING id
    `;
    return rows.length > 0;
  }

  /**
   * The unexpired pending setup of a user without 2FA: the decrypted secret,
   * and the stored ciphertext that identifies this setup for
   * {@link promotePendingTwoFactor}.
   */
  async findPendingTwoFactor(
    tx: TenantTx | Sql,
    userId: string,
  ): Promise<{ secret: string; setupId: string } | null> {
    const rows = await tx<{ stored: string }[]>`
      SELECT two_factor_pending_secret AS stored
      FROM users
      WHERE id = ${userId}
        AND two_factor_enabled = false
        AND two_factor_pending_secret IS NOT NULL
        AND two_factor_pending_expires_at > now()
      LIMIT 1
    `;
    const stored = rows[0]?.stored;
    return stored
      ? {
          secret: openColumn(stored, twoFactorSecretRef(userId)),
          setupId: stored,
        }
      : null;
  }

  /**
   * Enables 2FA by promoting the pending setup identified by `setupId` to the
   * active secret and recovery codes, recording `acceptedStep` (the TOTP step
   * that confirmed it) as used. A single UPDATE, so it only succeeds while
   * 2FA is off and that exact setup is still pending and unexpired; returns
   * false otherwise.
   */
  async promotePendingTwoFactor(
    tx: TenantTx | Sql,
    userId: string,
    setupId: string,
    acceptedStep: number,
  ): Promise<boolean> {
    const rows = await tx<{ id: string }[]>`
      UPDATE users
      SET
        two_factor_enabled = true,
        two_factor_last_step = ${acceptedStep},
        two_factor_secret = two_factor_pending_secret,
        two_factor_recovery_codes = two_factor_pending_recovery_codes,
        two_factor_pending_secret = NULL,
        two_factor_pending_recovery_codes = NULL,
        two_factor_pending_expires_at = NULL,
        updated_at = now()
      WHERE id = ${userId}
        AND two_factor_enabled = false
        AND two_factor_pending_secret = ${setupId}
        AND two_factor_pending_expires_at > now()
      RETURNING id
    `;
    return rows.length > 0;
  }

  /** Deletes every session of the user except `keepToken` (a raw token, if given). */
  async revokeOtherSessions(
    tx: TenantTx | Sql,
    userId: string,
    keepToken: string | undefined,
  ): Promise<number> {
    const keepHash =
      keepToken === undefined ? null : hashBearerToken(keepToken);
    // TEN-1 (D-10): sessions are deleted through the function, not directly.
    const [row] = await tx<{ n: number }[]>`
      SELECT public.librehr_auth_revoke_user_sessions(${userId}::uuid, ${keepHash}::text) AS n`;
    return row?.n ?? 0;
  }

  /**
   * Replaces a legacy plaintext secret with its encrypted form. A no-op when
   * the stored value changed in the meantime (e.g. 2FA was disabled).
   */
  async reencryptTwoFactorSecret(
    tx: TenantTx | Sql,
    userId: string,
    plaintextSecret: string,
  ): Promise<void> {
    await tx`
      UPDATE users
      SET two_factor_secret = ${sealColumn(plaintextSecret, twoFactorSecretRef(userId))},
          updated_at = now()
      WHERE id = ${userId} AND two_factor_secret = ${plaintextSecret}
    `;
  }

  async disableTwoFactor(
    tx: TenantTx | Sql,
    userId: string,
    expectedStoredSecret: string,
  ): Promise<boolean> {
    const rows = await tx<{ id: string }[]>`
      UPDATE users
      SET
        two_factor_enabled = false,
        two_factor_secret = NULL,
        two_factor_recovery_codes = NULL,
        two_factor_pending_secret = NULL,
        two_factor_pending_recovery_codes = NULL,
        two_factor_pending_expires_at = NULL,
        updated_at = now()
      WHERE id = ${userId} AND two_factor_enabled = true
        AND two_factor_secret = ${expectedStoredSecret}
      RETURNING id
    `;
    return rows.length > 0;
  }

  /**
   * AUTH-003 admin reset of a lost second factor: clears the secret,
   * recovery codes, pending setup and last step. False when the account has
   * no 2FA on.
   */
  async resetTwoFactor(tx: TenantTx | Sql, userId: string): Promise<boolean> {
    const rows = await tx<{ id: string }[]>`
      UPDATE users
      SET
        two_factor_enabled = false,
        two_factor_secret = NULL,
        two_factor_recovery_codes = NULL,
        two_factor_pending_secret = NULL,
        two_factor_pending_recovery_codes = NULL,
        two_factor_pending_expires_at = NULL,
        two_factor_last_step = NULL,
        updated_at = now()
      WHERE id = ${userId} AND two_factor_enabled = true
      RETURNING id
    `;
    return rows.length > 0;
  }

  /**
   * AUTH-003: whether a member of the current organization also belongs to
   * another active one (migration 0081). Null when the user is not a member
   * of the current organization at all.
   */
  async isMemberElsewhere(
    tx: TenantTx,
    userId: string,
  ): Promise<boolean | null> {
    const [row] = await tx<{ elsewhere: boolean | null }[]>`
      SELECT public.librehr_auth_member_elsewhere(${userId}::uuid) AS elsewhere`;
    return row?.elsewhere ?? null;
  }

  /**
   * Records `step` as the newest accepted TOTP time step, only if it is later
   * than the stored one. One conditional UPDATE, so of two requests carrying
   * the same code only one succeeds; returns false for a replay.
   */
  async consumeTotpStep(
    tx: TenantTx | Sql,
    userId: string,
    step: number,
    expectedStoredSecret: string,
  ): Promise<boolean> {
    const rows = await tx<{ id: string }[]>`
      UPDATE users
      SET two_factor_last_step = ${step}, updated_at = now()
      WHERE id = ${userId}
        AND two_factor_secret = ${expectedStoredSecret}
        AND two_factor_enabled = true
        AND (two_factor_last_step IS NULL OR two_factor_last_step < ${step})
      RETURNING id
    `;
    return rows.length > 0;
  }

  /**
   * Burns a recovery code: removes its hash from the stored array in one
   * conditional UPDATE, so of two parallel requests with the same code only
   * one succeeds. Returns false when the code is not (or no longer) stored.
   */
  async burnRecoveryCode(
    tx: TenantTx | Sql,
    userId: string,
    codeHash: string,
  ): Promise<boolean> {
    const rows = await tx<{ id: string }[]>`
      UPDATE users
      SET two_factor_recovery_codes = two_factor_recovery_codes - ${codeHash}::text,
          updated_at = now()
      WHERE id = ${userId}
        AND two_factor_enabled = true
        AND jsonb_typeof(two_factor_recovery_codes) = 'array'
        -- Not constant time, and need not be: it compares SHA-256 hashes of
        -- 64-bit random codes, so timing reveals nothing usable about a code.
        AND two_factor_recovery_codes @> jsonb_build_array(${codeHash}::text)
      RETURNING id
    `;
    return rows.length > 0;
  }
}
