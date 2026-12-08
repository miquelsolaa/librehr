import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Sql } from "postgres";
import { describe, expect, it } from "vitest";
import { createApp, type AppDependencies } from "../src/app.js";
import type { AuthPort } from "../src/ports/auth.js";
import {
  AUTHZ_EXEMPTIONS,
  type ExemptionGroup,
} from "./support/authz-exemptions.js";
import {
  businessEdition,
  hasBusinessEdition,
} from "./support/business-edition.js";

/**
 * Route inventory ratchet (AGENTS.md section 6, REVIEW.md "authorization
 * tests for new endpoints"). Every /v1 route the app registers must be
 * covered by an authorization matrix suite or listed, with a reason, in
 * support/authz-exemptions.ts. A new route without either fails here.
 * Runs without a database: the app is built on stub dependencies and only
 * its route table is read.
 */

const VERBS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE"]);
const TEST_DIR = fileURLToPath(new URL(".", import.meta.url));

const stubSql = Object.assign(async () => [], {
  begin: async (fn: (tx: unknown) => unknown) => fn(async () => []),
}) as unknown as Sql;

const stubAuth: AuthPort = {
  async verifyCredentials() {
    return null;
  },
  async createSession() {
    throw new Error("not used by the route inventory");
  },
  async getSession() {
    return null;
  },
  async revokeSession() {},
};

/** Preserve the order and duplicates Hono uses to match requests. */
function routeTable(
  edition: Pick<AppDependencies, "license" | "extensions"> = {},
) {
  const { routes } = createApp({
    sql: stubSql,
    authPort: stubAuth,
    ...edition,
  });
  return routes.map(({ method, path }) => ({ method, path }));
}

/** Unique versioned application routes for the authorization coverage check. */
function registeredRoutes(table: ReturnType<typeof routeTable>): Set<string> {
  return new Set(
    table
      .filter(
        ({ method, path }) => VERBS.has(method) && path.startsWith("/v1/"),
      )
      .map(({ method, path }) => `${method} ${path}`),
  );
}

/**
 * Routes registered by matrix suites: `*-authz.int.test.ts` files that import
 * support/authz-matrix. Read statically from the source so the inventory
 * needs no database: a `describeEndpoint` spec with literal
 * `method: "X", route: "/v1/..."`, or a hand-written `describe("X /v1/...")`.
 * Comments are stripped first, so a commented-out spec earns no credit.
 */
const MATRIX_FILE = /-authz\.int\.test\.ts$/;
/** Modifiers that would let a matrix spec register without running. */
const SKIPPED =
  /\b(?:describe|it|test)\s*\.\s*(?:skip|skipIf|runIf|todo|only)\b|\bx(?:it|describe)\s*\(/g;

const stripComments = (source: string) =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

function matrixSources(): [string, string][] {
  return readdirSync(TEST_DIR)
    .filter((file) => MATRIX_FILE.test(file))
    .map((file): [string, string] => [
      file,
      stripComments(readFileSync(`${TEST_DIR}${file}`, "utf8")),
    ])
    .filter(([, source]) => source.includes("./support/authz-matrix.js"));
}

function matrixRoutes(): Map<string, string> {
  const found = new Map<string, string>();
  const spec =
    /method:\s*"(GET|POST|PUT|PATCH|DELETE)",\s*route:\s*"(\/v1\/[^"]+)"/g;
  const title = /describe\(\s*"(GET|POST|PUT|PATCH|DELETE) (\/v1\/[^\s"]+)/g;
  for (const [file, source] of matrixSources()) {
    for (const re of [spec, title]) {
      for (const m of source.matchAll(re)) found.set(`${m[1]} ${m[2]}`, file);
    }
  }
  return found;
}

/**
 * Matrix specs whose `crossTenant` list is empty (D-9, TEN-5). Each
 * `describeEndpoint(` block is checked on its own `crossTenant` key, so a
 * populated list in one spec cannot hide an empty one in the next.
 */
function emptyCrossTenantRoutes(sources: [string, string][]): string[] {
  const route =
    /method:\s*"(GET|POST|PUT|PATCH|DELETE)",\s*route:\s*"(\/v1\/[^"]+)"/;
  const found: string[] = [];
  for (const [file, source] of sources) {
    for (const block of source.split("describeEndpoint(").slice(1)) {
      const at = block.indexOf("crossTenant:");
      const empty =
        at === -1 || /^crossTenant:\s*\[\s*\]/.test(block.slice(at));
      if (!empty) continue;
      const named = route.exec(block);
      found.push(named ? `${named[1]} ${named[2]}` : `unnamed spec (${file})`);
    }
  }
  return found;
}

/**
 * Authenticated routes still waiting for a matrix (#289). Frozen at the count
 * when the inventory landed: covering a route lowers it, and nothing may
 * raise it. New authenticated routes ship with a matrix instead.
 */
const BACKLOG_CEILING = 0;

// The Business build is checked with the edition fixture, without importing
// ee/ here; a Community build (ee/ deleted) checks Community only.
const community = routeTable();
const business = hasBusinessEdition
  ? routeTable(businessEdition(["sso"]))
  : null;
const editions: [string, Set<string>][] = [
  ["community", registeredRoutes(community)],
];
if (business) editions.push(["business", registeredRoutes(business)]);
const allRoutes = new Set(editions.flatMap(([, r]) => [...r]));
const matrix = matrixRoutes();

const exemptions = new Map<string, ExemptionGroup>();
const duplicates: string[] = [];
for (const group of AUTHZ_EXEMPTIONS) {
  for (const route of group.routes) {
    if (exemptions.has(route)) duplicates.push(route);
    exemptions.set(route, group);
  }
}

const appliesTo = (group: ExemptionGroup, edition: string) =>
  group.edition === undefined || group.edition === edition;

describe("route inventory", () => {
  it("preserves the registration order when moving Community handlers (#218)", async () => {
    const registrations = community.map(
      ({ method, path }) => `${method} ${path}`,
    );
    await expect(registrations.join("\n") + "\n").toMatchFileSnapshot(
      "fixtures/community-route-order.txt",
    );
  });

  it("finds the matrix suites", () => {
    expect(matrix.size).toBeGreaterThan(0);
    expect(allRoutes.has("GET /v1/me")).toBe(true);
  });

  it("runs every matrix spec (no skipped, todo or focused blocks)", () => {
    const skipped = matrixSources().flatMap(([file, source]) =>
      [...source.matchAll(SKIPPED)].map((m) => `${file}: ${m[0]}`),
    );
    expect(skipped, "a skipped matrix spec earns no coverage").toEqual([]);
  });

  it("never grows the backlog of authenticated routes without a matrix", () => {
    const backlog = AUTHZ_EXEMPTIONS.filter((g) => !g.public).reduce(
      (n, g) => n + g.routes.length,
      0,
    );
    expect(
      backlog,
      "Non-public exemptions grew: give the new route a matrix suite " +
        "(docs/guides/testing-authorization.md) instead of an exemption",
    ).toBeLessThanOrEqual(BACKLOG_CEILING);
    expect(
      backlog,
      `The backlog shrank to ${backlog}: lower BACKLOG_CEILING to match`,
    ).toBe(BACKLOG_CEILING);
  });

  for (const [edition, routes] of editions) {
    it(`covers every ${edition} /v1 route with a matrix or an exemption`, () => {
      const uncovered = [...routes].filter((route) => {
        const group = exemptions.get(route);
        return !matrix.has(route) && !(group && appliesTo(group, edition));
      });
      expect(
        uncovered.sort(),
        "These routes have no authorization matrix. Add a describeEndpoint " +
          "spec (docs/guides/testing-authorization.md) or, for a public " +
          "route, an entry with a reason in test/support/authz-exemptions.ts",
      ).toEqual([]);
    });
  }

  // A Business-only route can only be resolved in a Business build.
  it.skipIf(!hasBusinessEdition)(
    "only names registered routes in matrix specs",
    () => {
      const unknown = [...matrix]
        .filter(([route]) => !allRoutes.has(route))
        .map(([route, file]) => `${route} (${file})`);
      expect(unknown, "matrix spec route does not match the app").toEqual([]);
    },
  );

  it("gives every matrix route a cross-tenant case (D-9, TEN-5)", () => {
    const empty = emptyCrossTenantRoutes(matrixSources()).filter(
      (route) => !exemptions.get(route)?.public,
    );
    expect(
      empty.sort(),
      "crossTenant is empty: add a case that sends another tenant's " +
        "identifiers and expects 404 or 403 (docs/guides/testing-authorization.md)",
    ).toEqual([]);
  });

  it("detects an empty crossTenant list among populated ones", () => {
    const sample: [string, string][] = [
      [
        "sample-authz.int.test.ts",
        `describeEndpoint(get, { method: "GET", route: "/v1/a/:id", path: () => "/v1/a", crossTenant: [{ label: "x", request: () => ({}) }] });
         describeEndpoint(get, { method: "POST", route: "/v1/b", path: () => "/v1/b", crossTenant: [] });`,
      ],
    ];
    expect(emptyCrossTenantRoutes(sample)).toEqual(["POST /v1/b"]);
  });

  it("has no stale or duplicate exemptions", () => {
    expect(duplicates, "listed twice").toEqual([]);
    const inMatrix = [...exemptions.keys()].filter((r) => matrix.has(r));
    expect(inMatrix, "now covered by a matrix: delete the exemption").toEqual(
      [],
    );
    const unregistered = [...exemptions].filter(([route, group]) =>
      editions.some(
        ([edition, routes]) => appliesTo(group, edition) && !routes.has(route),
      ),
    );
    expect(
      unregistered.map(([route]) => route),
      "exempted route is not registered (in the edition it names)",
    ).toEqual([]);
    // An edition-scoped group must name an edition the route is limited to.
    const scoped = [...exemptions]
      .filter(([, group]) => group.edition !== undefined)
      .filter(([route, group]) =>
        editions.some(([e, r]) => e !== group.edition && r.has(route)),
      );
    expect(
      scoped.map(([route]) => route),
      "registered in both editions: drop `edition`",
    ).toEqual([]);
  });

  it("gives every exemption a reason and an issue unless public", () => {
    const bad = AUTHZ_EXEMPTIONS.filter(
      (g) =>
        g.reason.trim().length === 0 ||
        g.routes.length === 0 ||
        (!g.public &&
          !/^https:\/\/github\.com\/miquelsolaa\/librehr\/issues\/\d+$/.test(
            g.issue ?? "",
          )),
    );
    expect(bad.map((g) => g.reason)).toEqual([]);
  });
});
