import type { TenantTx } from "../with-tenant.js";
import crypto from "node:crypto";
import {
  openColumn,
  sealColumn,
  storedEnvelopeVersion,
  type EncryptedColumnRef,
} from "../crypto/encrypted-columns.js";
import { jsonStringArray } from "./json-array.js";

/**
 * An SSO configuration as read for display or discovery. The client secret
 * is never part of it; use `getClientSecret` where the OIDC exchange needs
 * it.
 */
export interface SsoConfigRow {
  id: string;
  organizationId: string;
  provider: string;
  clientId: string;
  issuerUrl: string;
  enabled: boolean;
  enforceSso: boolean;
  allowedDomains: string[];
  createdAt: Date;
  updatedAt: Date;
}

export interface SaveSsoConfigInput {
  provider: string;
  clientId: string;
  /** Omitted to keep the stored secret (the UI never reads it back). */
  clientSecret?: string | undefined;
  issuerUrl: string;
  enabled: boolean;
  enforceSso: boolean;
  allowedDomains: string[];
}

/**
 * Thrown when a configuration is saved without a client secret and there is
 * no stored secret for the same provider, client id and issuer.
 */
export class SsoClientSecretRequiredError extends Error {
  constructor() {
    super(
      "A client secret is required for a new SSO configuration or a changed provider, client or issuer",
    );
    this.name = "SsoClientSecretRequiredError";
  }
}

// client_secret holds an envelope bound to its organization and
// configuration (AAD). Rows written before encryption hold the plaintext and
// rows written before AAD a version 1 envelope; both are re-encrypted on the
// next save or by the operator rewrap command (crypto-rewrap.repository.ts),
// and `getClientSecret` still reads them meanwhile.
function clientSecretRef(
  organizationId: string,
  configId: string,
): EncryptedColumnRef {
  return {
    table: "sso_configurations",
    column: "client_secret",
    organizationId,
    rowId: configId,
  };
}

/** Where a stored client secret lives: its organization and configuration. */
export interface ClientSecretOwner {
  organizationId: string;
  configId: string;
}

/**
 * The plaintext of a stored client secret: an envelope is decrypted, a legacy
 * plaintext row is returned as it is. For the OIDC token exchange only.
 */
export function decryptStoredClientSecret(
  stored: string,
  owner: ClientSecretOwner,
): string {
  return storedEnvelopeVersion(stored) === null
    ? stored
    : openColumn(stored, clientSecretRef(owner.organizationId, owner.configId));
}

const COLUMNS = `
  id,
  organization_id as "organizationId",
  provider,
  client_id as "clientId",
  issuer_url as "issuerUrl",
  enabled,
  enforce_sso as "enforceSso",
  allowed_domains as "allowedDomains",
  created_at as "createdAt",
  updated_at as "updatedAt"
`;

function toRow(row: SsoConfigRow): SsoConfigRow {
  return { ...row, allowedDomains: jsonStringArray(row.allowedDomains) };
}

export class SsoRepository {
  async getConfig(tx: TenantTx): Promise<SsoConfigRow | null> {
    const rows = await tx.unsafe<SsoConfigRow[]>(
      `SELECT ${COLUMNS} FROM sso_configurations LIMIT 1`,
    );
    const row = rows[0];
    return row ? toRow(row) : null;
  }

  /** The decrypted client secret, for the OIDC token exchange only. */
  async getClientSecret(tx: TenantTx): Promise<string | null> {
    const rows = await tx<
      { clientSecret: string; organizationId: string; configId: string }[]
    >`
      SELECT client_secret AS "clientSecret",
             organization_id AS "organizationId", id AS "configId"
      FROM sso_configurations LIMIT 1
    `;
    const row = rows[0];
    if (row === undefined) return null;
    return decryptStoredClientSecret(row.clientSecret, row);
  }

  /**
   * AUTH-004 (#219): locks the current organization's row until the end of
   * the transaction, so two requests that each remove a break-glass admin
   * cannot both pass the guard. The 2FA disable path takes the same lock in
   * librehr_auth_last_break_glass (0053). FOR NO KEY UPDATE does not block
   * the foreign-key checks of inserts into tenant tables.
   */
  private async lockBreakGlassAdmins(tx: TenantTx): Promise<void> {
    await tx`
      SELECT id FROM organizations
      WHERE id = current_setting('app.current_org', true)::uuid
      FOR NO KEY UPDATE
    `;
  }

  /**
   * AUTH-004: how many members of the current organization could still sign
   * in with a password while it requires SSO (break-glass): admins with
   * two-factor authentication whose access is not terminated. Same rule as
   * librehr_auth_password_access and librehr_auth_membership (0021, 0041);
   * memberships and employees are read under the tenant's RLS.
   */
  async countBreakGlassAdmins(
    tx: TenantTx,
    options: { excludeUserId?: string | undefined } = {},
  ): Promise<number> {
    await this.lockBreakGlassAdmins(tx);
    const exclude = options.excludeUserId ?? null;
    const rows = await tx<{ count: number }[]>`
      SELECT count(*)::int AS count
      FROM memberships m
      JOIN users u ON u.id = m.user_id
      JOIN organizations o ON o.id = m.organization_id
      WHERE m.role = 'admin'
        AND u.two_factor_enabled
        AND (${exclude}::uuid IS NULL OR m.user_id <> ${exclude}::uuid)
        AND NOT EXISTS (
          SELECT 1
          FROM employees e
          WHERE e.organization_id = m.organization_id
            AND e.user_id = m.user_id
            AND e.status = 'terminated'
            AND (
              e.termination_date IS NULL
              OR e.termination_date <= (now() AT TIME ZONE o.timezone)::date
            )
        )
    `;
    return rows[0]?.count ?? 0;
  }

  /**
   * AUTH-004: whether taking `userId` out of the break-glass admins (demoting
   * or terminating them) would leave the current organization requiring SSO
   * with none, so nobody could sign in with a password if the identity
   * provider fails. False when the organization does not require SSO or
   * `userId` is not one of its break-glass admins.
   */
  async isLastBreakGlassAdmin(tx: TenantTx, userId: string): Promise<boolean> {
    // Locked before the configuration is read, so enabling "Require SSO" and
    // removing an admin are serialized too.
    await this.lockBreakGlassAdmins(tx);
    const config = await this.getConfig(tx);
    if (!config?.enabled || !config.enforceSso) return false;
    const all = await this.countBreakGlassAdmins(tx);
    if (all === 0) return false;
    return (
      (await this.countBreakGlassAdmins(tx, { excludeUserId: userId })) === 0
    );
  }

  /**
   * AUTH-004: unexpired personal access tokens of the current organization
   * (read under its RLS). "Require SSO" does not revoke them, so the admin
   * sees how many stay usable before turning it on.
   */
  async countActivePersonalAccessTokens(tx: TenantTx): Promise<number> {
    const rows = await tx<{ count: number }[]>`
      SELECT count(*)::int AS count
      FROM personal_access_tokens
      WHERE expires_at IS NULL OR expires_at > now()
    `;
    return rows[0]?.count ?? 0;
  }

  /**
   * Switches the stored configuration off and lifts SSO enforcement, keeping
   * everything else. Returns null when the organization has none.
   */
  async disableConfig(tx: TenantTx): Promise<SsoConfigRow | null> {
    const rows = await tx<SsoConfigRow[]>`
      UPDATE sso_configurations
      SET enabled = false, enforce_sso = false, updated_at = now()
      RETURNING ${tx.unsafe(COLUMNS)}
    `;
    const row = rows[0];
    return row ? toRow(row) : null;
  }

  async saveConfig(
    tx: TenantTx,
    data: SaveSsoConfigInput,
  ): Promise<SsoConfigRow> {
    const existing = await tx<
      {
        id: string;
        organizationId: string;
        clientSecret: string;
        provider: string;
        clientId: string;
        issuerUrl: string;
      }[]
    >`
      SELECT id, organization_id AS "organizationId",
             client_secret AS "clientSecret", provider,
             client_id AS "clientId", issuer_url AS "issuerUrl"
      FROM sso_configurations LIMIT 1
    `;
    const current = existing[0];
    // The stored secret belongs to one client at one identity provider; it is
    // never carried over to another (it would be sent to the new issuer).
    const sameClient =
      current !== undefined &&
      current.provider === data.provider &&
      current.clientId === data.clientId &&
      current.issuerUrl === data.issuerUrl;

    // An update keeps the row (and so the context); an insert picks its id
    // here so the secret can be bound to it.
    const owner: ClientSecretOwner = {
      organizationId:
        current?.organizationId ?? tx.__tenantContext.organizationId,
      configId: current?.id ?? crypto.randomUUID(),
    };
    const ref = clientSecretRef(owner.organizationId, owner.configId);
    let encryptedSecret: string;
    if (data.clientSecret !== undefined) {
      encryptedSecret = sealColumn(data.clientSecret, ref);
    } else if (current && sameClient) {
      // A plaintext or version 1 secret is upgraded to version 2 on save.
      encryptedSecret =
        storedEnvelopeVersion(current.clientSecret) === 2
          ? current.clientSecret
          : sealColumn(
              decryptStoredClientSecret(current.clientSecret, owner),
              ref,
            );
    } else {
      throw new SsoClientSecretRequiredError();
    }

    if (current) {
      const rows = await tx<SsoConfigRow[]>`
        UPDATE sso_configurations
        SET
          provider = ${data.provider},
          client_id = ${data.clientId},
          client_secret = ${encryptedSecret},
          issuer_url = ${data.issuerUrl},
          enabled = ${data.enabled},
          enforce_sso = ${data.enforceSso},
          allowed_domains = ${tx.json(data.allowedDomains)},
          updated_at = now()
        WHERE id = ${current.id}
        RETURNING ${tx.unsafe(COLUMNS)}
      `;
      return toRow(rows[0]!);
    }

    const rows = await tx<SsoConfigRow[]>`
      INSERT INTO sso_configurations (
        id, provider, client_id, client_secret, issuer_url,
        enabled, enforce_sso, allowed_domains
      ) VALUES (
        ${owner.configId},
        ${data.provider},
        ${data.clientId},
        ${encryptedSecret},
        ${data.issuerUrl},
        ${data.enabled},
        ${data.enforceSso},
        ${tx.json(data.allowedDomains)}
      )
      RETURNING ${tx.unsafe(COLUMNS)}
    `;
    return toRow(rows[0]!);
  }
}
