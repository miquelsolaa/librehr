import { Hono } from "hono";
import type { Sql } from "postgres";
import {
  type AuthUser,
  createProblemDetails,
  CreatePersonalAccessTokenSchema,
  parsePatScopes,
} from "@librehr/contracts";
import {
  withTenant,
  TokenRepository,
  AuditRepository,
  hashBearerToken,
} from "@librehr/db";
import { UnauthorizedError } from "../errors/index.js";
import type { AuthSession } from "../ports/auth.js";
import { IdParamSchema, parseJsonBody, parseParams } from "../lib/validate.js";
import { requireAuth } from "../middleware/auth.js";

export function createTokenRoutes(sql: Sql) {
  const router = new Hono();
  const tokenRepo = new TokenRepository();
  const auditRepo = new AuditRepository();

  // 1. GET /tokens - List PATs for current user (ADM-006)
  router.get("/tokens", requireAuth, async (c) => {
    const user = (c.get as (key: string) => unknown)("user") as AuthUser;

    const tokens = await withTenant(
      sql,
      { organizationId: user.organizationId, userId: user.id },
      async (tx) => {
        return tokenRepo.listByUser(tx, user.id);
      },
    );

    return c.json(
      tokens.map(({ tokenHash: _tokenHash, ...t }) => ({
        ...t,
        scopes: parsePatScopes(t.scopes),
        expiresAt: t.expiresAt ? t.expiresAt.toISOString() : null,
        lastUsedAt: t.lastUsedAt ? t.lastUsedAt.toISOString() : null,
        createdAt: t.createdAt.toISOString(),
      })),
    );
  });

  // 2. POST /tokens - Generate a new PAT (ADM-006)
  router.post("/tokens", requireAuth, async (c) => {
    const user = (c.get as (key: string) => unknown)("user") as AuthUser;

    const input = await parseJsonBody(c, CreatePersonalAccessTokenSchema, {
      status: 422,
      detail: "Invalid token creation payload",
    });

    const session = (c.get as (key: string) => unknown)("session") as
      AuthSession | undefined;
    if (!session) throw new UnauthorizedError();

    const { name, scopes, expiresInDays } = input;
    const expiresAt = expiresInDays
      ? new Date(Date.now() + expiresInDays * 24 * 60 * 60 * 1000)
      : null;

    const result = await withTenant(
      sql,
      { organizationId: user.organizationId, userId: user.id },
      async (tx) => {
        // Email confirmation takes the exclusive account lock before it
        // revokes credentials. After getting our shared lock, re-read the
        // initiating session in a new statement before issuing a PAT.
        await tx`SELECT id FROM users WHERE id = ${user.id} FOR KEY SHARE`;
        // TEN-1 (D-10): the function takes the same row lock on the session.
        const [live] = await tx<{ live: boolean }[]>`
          SELECT public.librehr_auth_session_is_live(
            ${user.id}::uuid, ${hashBearerToken(session.token)}::text) AS live`;
        if (!live?.live) throw new UnauthorizedError();

        const created = await tokenRepo.createToken(tx, {
          userId: user.id,
          name,
          scopes,
          expiresAt,
        });

        await auditRepo.log(tx, {
          actorId: user.id,
          action: "token.create",
          resourceType: "personal_access_token",
          resourceId: created.token.id,
          metadata: { name, prefix: created.token.prefix, scopes },
        });

        return created;
      },
    );

    const { tokenHash: _tokenHash, ...token } = result.token;
    return c.json(
      {
        token: {
          ...token,
          scopes: parsePatScopes(token.scopes),
          expiresAt: result.token.expiresAt
            ? result.token.expiresAt.toISOString()
            : null,
          lastUsedAt: null,
          createdAt: result.token.createdAt.toISOString(),
        },
        plainToken: result.plainToken,
      },
      201,
    );
  });

  // 3. DELETE /tokens/:id - Revoke a PAT
  router.delete("/tokens/:id", requireAuth, async (c) => {
    const user = (c.get as (key: string) => unknown)("user") as AuthUser;
    const { id } = parseParams(c, IdParamSchema, {
      detail: "Token not found or not owned by user",
    });

    const deleted = await withTenant(
      sql,
      { organizationId: user.organizationId, userId: user.id },
      async (tx) => {
        const success = await tokenRepo.delete(tx, id, user.id);
        if (success) {
          await auditRepo.log(tx, {
            actorId: user.id,
            action: "token.revoke",
            resourceType: "personal_access_token",
            resourceId: id,
          });
        }
        return success;
      },
    );

    if (!deleted) {
      return c.json(
        createProblemDetails({
          status: 404,
          title: "Not Found",
          detail: "Token not found or not owned by user",
          code: "NOT_FOUND",
        }),
        404,
        { "Content-Type": "application/problem+json" },
      );
    }

    return c.json({ success: true });
  });

  return router;
}
