import { readFileSync } from "node:fs";
import type { Sql } from "postgres";
import { describe, expect, it } from "vitest";
import { createApp, type AppDependencies } from "../src/app.js";
import type { AuthPort } from "../src/ports/auth.js";
import { ENROLMENT_ALLOWED_ROUTES } from "../src/middleware/two-factor-enforcement.js";
import {
  businessEdition,
  hasBusinessEdition,
} from "./support/business-edition.js";

/**
 * AUTH-003 ratchet: every `/v1/auth` and `/v1/sso` route is either open to a
 * member who still has to enrol 2FA (ENROLMENT_ALLOWED_ROUTES in
 * src/middleware/two-factor-enforcement.ts) or listed below as closed. A new
 * route under either prefix fails here until someone decides which. Runs
 * without a database: only the route tables are read.
 */

/** Routes deliberately closed until the account enrols 2FA, with why. */
const CLOSED_UNTIL_ENROLLED: Record<string, string> = {
  "POST /v1/auth/2fa/disable": "an unenrolled account has nothing to disable",
  "POST /v1/auth/email-verification": "not needed to enrol or to leave",
  "GET /v1/sso/config": "organization settings (admin)",
  "POST /v1/sso/config": "organization settings (admin)",
  "POST /v1/sso/config/disable": "organization settings (admin)",
};

const PREFIX = /^\/v1\/(auth|sso)(\/|$)/;
const VERBS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE"]);

const stubSql = Object.assign(async () => [], {
  begin: async (fn: (tx: unknown) => unknown) => fn(async () => []),
}) as unknown as Sql;

const stubAuth: AuthPort = {
  async verifyCredentials() {
    return null;
  },
  async createSession() {
    throw new Error("not used by the enrolment route inventory");
  },
  async getSession() {
    return null;
  },
  async revokeSession() {},
};

function registeredRoutes(
  edition: Pick<AppDependencies, "license" | "extensions"> = {},
): string[] {
  const { routes } = createApp({
    sql: stubSql,
    authPort: stubAuth,
    ...edition,
  });
  return routes
    .filter(({ method, path }) => VERBS.has(method) && path.startsWith("/v1/"))
    .map(({ method, path }) => `${method} ${path}`);
}

/** The Community route order snapshot kept by route-inventory.test.ts. */
function communityFixtureRoutes(): string[] {
  return readFileSync(
    new URL("./fixtures/community-route-order.txt", import.meta.url),
    "utf8",
  )
    .split("\n")
    .filter((line) => VERBS.has(line.split(" ")[0] ?? ""));
}

const allRoutes = new Set([
  ...communityFixtureRoutes(),
  ...registeredRoutes(),
  ...(hasBusinessEdition ? registeredRoutes(businessEdition(["sso"])) : []),
]);
const allowed = new Set(ENROLMENT_ALLOWED_ROUTES.map(([m, r]) => `${m} ${r}`));

describe("2FA enrolment route classification (AUTH-003)", () => {
  it("classifies every /v1/auth and /v1/sso route", () => {
    const unclassified = [...allRoutes]
      .filter((route) => PREFIX.test(route.split(" ")[1] ?? ""))
      .filter(
        (route) => !allowed.has(route) && !(route in CLOSED_UNTIL_ENROLLED),
      );
    expect(
      unclassified.sort(),
      "Decide whether a member who has not enrolled 2FA may call these: add " +
        "them to ENROLMENT_ALLOWED_ROUTES or to CLOSED_UNTIL_ENROLLED",
    ).toEqual([]);
  });

  it("never both allows and closes a route", () => {
    const both = Object.keys(CLOSED_UNTIL_ENROLLED).filter((r) =>
      allowed.has(r),
    );
    expect(both).toEqual([]);
  });

  it("only allows routes the app registers", () => {
    const unknown = [...allowed].filter(
      (route) =>
        !allRoutes.has(route) &&
        // Business-only sign-in routes exist only in a Business build.
        (hasBusinessEdition || !route.includes(" /v1/sso/")),
    );
    expect(unknown).toEqual([]);
  });
});
