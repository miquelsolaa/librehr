import type { Sql } from "postgres";
import { describe, expect, it } from "vitest";
import { createApp, type AppDependencies } from "../src/app.js";
import type { AuthPort } from "../src/ports/auth.js";
import {
  PAT_CLASSIFIED_ROUTES,
  PAT_INTERACTIVE_ONLY,
  patRouteScope,
} from "../src/middleware/pat-scope-table.js";
import {
  businessEdition,
  hasBusinessEdition,
} from "./support/business-edition.js";

/**
 * Token-scope ratchet (ADM-006). Every /v1 route the app registers must be
 * classified in src/middleware/pat-scope-table.ts (read, write, admin or
 * none) or fall in an interactive-only group. An unclassified route is
 * already refused for tokens at runtime; this test makes the author decide
 * instead of shipping a route that tokens silently cannot use, and makes the
 * decision visible in review. Runs without a database, like the route
 * inventory: only the route table is read.
 */

const VERBS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE"]);

const stubSql = Object.assign(async () => [], {
  begin: async (fn: (tx: unknown) => unknown) => fn(async () => []),
}) as unknown as Sql;

const stubAuth: AuthPort = {
  async verifyCredentials() {
    return null;
  },
  async createSession() {
    throw new Error("not used by the token-scope inventory");
  },
  async getSession() {
    return null;
  },
  async revokeSession() {},
};

function registeredRoutes(
  edition: Pick<AppDependencies, "license" | "extensions"> = {},
): Set<string> {
  const { routes } = createApp({
    sql: stubSql,
    authPort: stubAuth,
    ...edition,
  });
  return new Set(
    routes
      .filter(
        ({ method, path }) => VERBS.has(method) && path.startsWith("/v1/"),
      )
      .map(({ method, path }) => `${method} ${path}`),
  );
}

/** A concrete path for a route template: parameters become a sample id. */
const sample = (template: string) =>
  template.replace(/:[^/]+/g, "3f0c2d9e-sample");

const interactiveOnly = (route: string) => {
  const path = sample(route.slice(route.indexOf(" ") + 1));
  return PAT_INTERACTIVE_ONLY.some((re) => re.test(path));
};

const editions: [string, Set<string>][] = [["community", registeredRoutes()]];
if (hasBusinessEdition) {
  editions.push(["business", registeredRoutes(businessEdition(["sso"]))]);
}
const allRoutes = new Set(editions.flatMap(([, routes]) => [...routes]));

describe("personal access token scope inventory (ADM-006)", () => {
  for (const [edition, routes] of editions) {
    it(`classifies every ${edition} /v1 route`, () => {
      const unclassified = [...routes].filter(
        (route) => !PAT_CLASSIFIED_ROUTES.has(route) && !interactiveOnly(route),
      );
      expect(
        unclassified.sort(),
        "These routes have no token-scope classification. Add each one to " +
          "src/middleware/pat-scope-table.ts as read, write, admin or none " +
          "and document it in docs/guides/api-tokens.md",
      ).toEqual([]);
    });
  }

  // A Business-only route can only be resolved in a Business build.
  it.skipIf(!hasBusinessEdition)("lists no route the app lacks", () => {
    const stale = [...PAT_CLASSIFIED_ROUTES.keys()].filter(
      (route) => !allRoutes.has(route),
    );
    expect(stale, "classified but not registered: delete the row").toEqual([]);
  });

  it("resolves every classified route to its own scope", () => {
    // Guards the literal-over-parameter rule: `/v1/employees/export` must
    // not resolve as `/v1/employees/:id`.
    const wrong = [...PAT_CLASSIFIED_ROUTES]
      .filter(([route]) => !interactiveOnly(route))
      .filter(([route, scope]) => {
        const [method = "", template = ""] = route.split(" ");
        return patRouteScope(method, sample(template)) !== scope;
      })
      .map(([route]) => route);
    expect(wrong).toEqual([]);
  });

  it("keeps the routes that must never be reachable with a token closed", () => {
    for (const route of allRoutes) {
      const [method = "", template = ""] = route.split(" ");
      const closed =
        /^\/v1\/(auth|tokens|sso|auditors|kiosks|settings|reports)(\/|$)/.test(
          template,
        ) ||
        /\/pin$/.test(template) ||
        /^\/v1\/documents\/.*\/download$/.test(template) ||
        template === "/v1/time/kiosk/clock";
      if (closed) {
        expect(patRouteScope(method, sample(template)), route).toBe("none");
      }
    }
  });

  it("never opens a bulk export or an admin group to read or write", () => {
    for (const [route, scope] of PAT_CLASSIFIED_ROUTES) {
      const template = route.slice(route.indexOf(" ") + 1);
      if (
        /export|\/import$/.test(template) ||
        /^\/v1\/(audit|webhooks)(\/|$)/.test(template)
      ) {
        expect(["admin", "none"], route).toContain(scope);
      }
    }
  });

  it("refuses anything unlisted", () => {
    expect(patRouteScope("GET", "/v1/something/new")).toBe("none");
    expect(patRouteScope("DELETE", "/v1/employees/abc")).toBe("none");
    expect(patRouteScope("GET", "/v1/employees/abc/extra/deep")).toBe("none");
    expect(patRouteScope("GET", "/healthz")).toBe("none");
  });
});
