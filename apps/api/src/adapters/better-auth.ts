import crypto from "node:crypto";
import type { Sql } from "postgres";
import {
  AuditRepository,
  IdentityRepository,
  SsoRepository,
  hashBearerToken,
  withTenant,
} from "@librehr/db";
import type {
  AuthPort,
  AuthSession,
  CreateSessionOptions,
  SessionSubject,
} from "../ports/auth.js";
import { verifyPassword } from "../lib/password.js";
import { SsoRequiredError } from "../errors/index.js";
import { logger } from "../middleware/logger.js";

/** Sessions last 7 days; the cookie Max-Age is derived from expiresAt. */
export const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Session auth on the runtime role (librehr_app, bound by RLS). users and
 * sessions are global tables; memberships are resolved through the identity
 * lookup functions (migrations 0019/0020), always keyed by a secret the
 * caller holds (a session token), never by a bare user id.
 */
export interface BetterAuthAdapterOptions {
  /**
   * AUTH-004 "Require SSO" is active on this instance: the licence grants
   * `sso` (see lib/sso-enforcement.ts). When false, organizations'
   * enforce_sso settings are stored but have no effect.
   */
  ssoEnforcement?: boolean | undefined;
}

export class BetterAuthAdapter implements AuthPort {
  private sql: Sql;
  private identity = new IdentityRepository();
  private audit = new AuditRepository();
  private ssoEnforcement: boolean;

  constructor(sql: Sql, options: BetterAuthAdapterOptions = {}) {
    this.sql = sql;
    this.ssoEnforcement = options.ssoEnforcement ?? false;
  }

  async verifyCredentials(
    email: string,
    password: string,
  ): Promise<SessionSubject | null> {
    // AUTH-001: addresses are stored in lower case (0081).
    const normalized = email.trim().toLowerCase();
    const users = await this.sql<
      {
        id: string;
        email: string;
        name: string;
        two_factor_enabled: boolean;
        password_hash: string | null;
      }[]
    >`
      SELECT id, email, name, password_hash, COALESCE(two_factor_enabled, false) as two_factor_enabled
      FROM users
      WHERE email = ${normalized}
      LIMIT 1
    `;

    const user = users[0];
    // An unknown email still pays one scrypt (verifyPassword's decoy), so the
    // response time does not reveal which addresses have accounts.
    const valid = await verifyPassword(password, user?.password_hash ?? null);
    if (!user || !valid) return null;

    // No organization yet: createSession binds the session to the user's
    // default membership through the session token.
    return {
      id: user.id,
      email: user.email,
      name: user.name,
      twoFactorEnabled: user.two_factor_enabled,
      passwordHash: user.password_hash ?? undefined,
    };
  }

  async createSession(
    user: SessionSubject,
    options: CreateSessionOptions = {},
  ): Promise<AuthSession | null> {
    const token = crypto.randomBytes(32).toString("hex");
    const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
    const authMethod = options.authMethod ?? "password";
    if (authMethod === "sso" && !user.organizationId) {
      // AUTH-004: enforcement is never checked for an SSO session, so it must
      // open only in the organization whose identity provider vouched for it.
      throw new Error("An SSO session must be pinned to an organization");
    }

    // Take the account lock before inserting. If an email confirmation
    // just won that lock, the old password login address no longer matches.
    // TEN-1 (D-10): sessions are written only through the function, which
    // holds the same predicate and the same account lock as before.
    const [created] = await this.sql<{ created: number }[]>`
      SELECT public.librehr_auth_create_session(
        ${user.id}::uuid,
        ${user.email},
        ${user.passwordHash ?? null}::text,
        ${hashBearerToken(token)},
        ${expiresAt}::timestamptz,
        ${user.organizationId ?? null}::uuid,
        ${authMethod}::text,
        ${options.verifiedTwoFactorSecret ?? null}::text
      ) AS created`;
    if (created?.created !== 1) return null;

    // Picks the pinned org (or the default membership), refusing memberships
    // of terminated employees (EMP-007) and, for password sessions while
    // enforcement is active, of organizations that require SSO (AUTH-004).
    const membership = await this.identity.bindSessionOrganization(
      this.sql,
      token,
      { enforceSso: this.ssoEnforcement },
    );
    const refusedBreakGlass =
      membership?.ssoRequired === false &&
      membership.breakGlass &&
      options.allowBreakGlass === false;
    if (!membership || membership.ssoRequired || refusedBreakGlass) {
      await this.revokeSession(token);
      if (membership?.ssoRequired || refusedBreakGlass) {
        // No user id, email or organization (AGENTS.md section 4).
        logger.warn(
          { code: "SSO_REQUIRED" },
          "password session refused: organization requires single sign-on",
        );
        throw new SsoRequiredError();
      }
      return null;
    }

    // PRIV-10 (D-15): every sign-in is audited in the organization it opened
    // in, with ids and the method only. If the entry cannot be written the
    // session is revoked, as for break-glass sign-ins (AUTH-004).
    try {
      await withTenant(
        this.sql,
        { organizationId: membership.organizationId, userId: user.id },
        (tx) =>
          this.audit.log(tx, {
            actorId: user.id,
            action: "auth.sign_in",
            resourceType: "user",
            resourceId: user.id,
            metadata: { authMethod },
          }),
      );
    } catch (err) {
      await this.revokeSession(token);
      throw err;
    }

    return {
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        role: membership.role,
        organizationId: membership.organizationId,
        ...(user.twoFactorEnabled !== undefined
          ? { twoFactorEnabled: user.twoFactorEnabled }
          : {}),
      },
      token,
      expiresAt,
      authMethod,
      breakGlass: membership.breakGlass,
    };
  }

  async requiresSsoForOrganization(organizationId: string): Promise<boolean> {
    if (!this.ssoEnforcement) return false;
    return withTenant(this.sql, { organizationId }, async (tx) => {
      const config = await new SsoRepository().getConfig(tx);
      return config?.enabled === true && config.enforceSso === true;
    });
  }

  async getSession(token: string): Promise<AuthSession | null> {
    const row = await this.identity.session(this.sql, token);
    if (!row) return null;
    // AUTH-004: checked at lookup time, so switching "Require SSO" on ends
    // password sessions at once and lifting it (or a licence lapse) restores
    // them. Nothing is deleted.
    if (
      this.ssoEnforcement &&
      row.authMethod === "password" &&
      !row.passwordAllowed
    ) {
      return null;
    }

    return {
      user: {
        id: row.userId,
        email: row.email,
        name: row.name,
        role: row.role,
        organizationId: row.organizationId,
        twoFactorEnabled: row.twoFactorEnabled,
      },
      token,
      expiresAt: new Date(row.expiresAt),
      authMethod: row.authMethod,
    };
  }

  async revokeSession(token: string): Promise<void> {
    await this
      .sql`SELECT public.librehr_auth_delete_session(${hashBearerToken(token)}::text)`;
  }
}
