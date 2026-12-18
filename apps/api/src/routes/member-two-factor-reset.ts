import { Hono } from "hono";
import type { Sql } from "postgres";
import type { TwoFactorResetResponse } from "@librehr/contracts";
import {
  AuditRepository,
  EmployeeRepository,
  SsoRepository,
  TokenRepository,
  UserRepository,
} from "@librehr/db";
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  SsoBreakGlassRequiredError,
} from "../errors/index.js";
import { IdParamSchema, parseParams } from "../lib/validate.js";
import { withUserTenant } from "../lib/with-user-tenant.js";
import { requireAuth } from "../middleware/auth.js";
import { requireInteractiveSession } from "../middleware/pat-scopes.js";
import { can, roleContext } from "../policies/can.js";

const employees = new EmployeeRepository();
const users = new UserRepository();
const tokens = new TokenRepository();
const sso = new SsoRepository();
const audit = new AuditRepository();

const employeeNotFound = () =>
  new NotFoundError({ detail: "Employee not found" });
const twoFactorNotEnabled = () =>
  new ConflictError({
    code: "TWO_FACTOR_NOT_ENABLED",
    detail: "This member has not set up two-factor authentication",
  });

/**
 * AUTH-003: an administrator resets the second factor of a member who lost
 * it (phone and recovery codes), so they can sign in with their password
 * and enrol again. Never their own (that is what recovery codes and the
 * operator's reset-two-factor command are for), never a member who also
 * has any membership in another organization, even a lapsed one (the
 * account's 2FA protects that one too: the operator resets those), and never
 * across tenants (RLS: 404). Ends the
 * member's sessions and personal access tokens and is audited.
 */
export function createMemberTwoFactorRoutes(sql: Sql) {
  const router = new Hono();

  router.post("/employees/:id/two-factor/reset", requireAuth, async (c) => {
    requireInteractiveSession(c);
    const user = c.get("user");
    const { id } = parseParams(c, IdParamSchema, {
      detail: "Employee not found",
    });
    if (!can(roleContext(user), "org.write"))
      throw new ForbiddenError({
        detail: "Only organization admins can reset two-factor authentication",
      });

    const result = await withUserTenant(
      sql,
      user,
      async (tx): Promise<TwoFactorResetResponse> => {
        const employee = await employees.findById(tx, id);
        if (!employee?.userId) throw employeeNotFound();
        const target = employee.userId;
        if (target === user.id)
          throw new ForbiddenError({
            code: "TWO_FACTOR_RESET_SELF",
            detail:
              "You cannot reset your own two-factor authentication; use a recovery code",
          });
        // Locks the account first, so an invitation to another organization
        // accepted meanwhile is seen (or waits for this reset to commit).
        const account = await users.lockForTwoFactorReset(tx, target);
        if (!account) throw employeeNotFound();
        // Before the other-organization check: for a member without 2FA the
        // answer must not tell whether they belong to another tenant.
        if (!account.twoFactorEnabled) throw twoFactorNotEnabled();
        if (account.elsewhere)
          throw new ConflictError({
            code: "TWO_FACTOR_RESET_OTHER_ORGANIZATION",
            detail:
              "This account also belongs to another organization; the instance operator can reset it",
          });
        if (await sso.isLastBreakGlassAdmin(tx, target))
          throw new SsoBreakGlassRequiredError();
        if (!(await users.resetTwoFactor(tx, target)))
          throw twoFactorNotEnabled();
        const sessionsRevoked = await users.revokeOtherSessions(
          tx,
          target,
          undefined,
        );
        const tokensRevoked = (await tokens.revokeAllForUser(tx, target))
          .length;
        await audit.log(tx, {
          actorId: user.id,
          action: "auth.2fa.reset",
          resourceType: "user",
          resourceId: target,
          metadata: { employeeId: id, sessionsRevoked, tokensRevoked },
        });
        return { sessionsRevoked, tokensRevoked };
      },
    );
    return c.json(result);
  });

  return router;
}
