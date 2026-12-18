import { describe, expect, it } from "vitest";
import {
  getTestDatabase,
  seedScopedOrg,
  seedTenantResources,
  tenantResourceLabels,
  type FixturePerson,
  type ScopedOrgFixture,
  type TenantResources,
  type TestDatabase,
} from "@librehr/testing";
import { runMigrations } from "@librehr/db/migrate";
import { sealedWebhookSecret } from "@librehr/db/test-support/webhook-fixtures";
import { createApp, type AppDependencies } from "../../src/app.js";
import { as, fixtureAuthPort } from "./fixture-app.js";
import { isolatedRateLimitStore } from "./rate-limit.js";

/**
 * Shared authorization matrix for API routes (AGENTS.md section 6, PRD
 * "RLS tenant isolation verified by tests"). One spec per route generates the
 * 401, per-role 403, validation, success and cross-tenant cases, so every
 * suite asserts the same things the same way.
 */

/** The fixture people of {@link ScopedOrgFixture}, by role in the scope tests. */
export type Persona = "admin" | "manager" | "report" | "peer" | "auditor";
export const PERSONAS: readonly Persona[] = [
  "admin",
  "manager",
  "report",
  "peer",
  "auditor",
];

type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

/** Anything that answers `app.request`, so the helper can be unit tested. */
export interface RequestTarget {
  request(path: string, init?: RequestInit): Response | Promise<Response>;
}

/** What every spec callback receives: two tenants, A (caller) and B (victim). */
export interface MatrixContext {
  app: RequestTarget;
  a: ScopedOrgFixture;
  b: ScopedOrgFixture;
}

/** Real-database context built by {@link bootTwoTenantApp}. */
export interface TwoTenantContext extends MatrixContext {
  app: ReturnType<typeof createApp>;
  db: TestDatabase;
  ra: TenantResources;
  rb: TenantResources;
}

/**
 * A case that fails today because of a known bug. It runs as `it.fails`, so
 * CI stays green and the case starts failing once the bug is fixed: the fix
 * PR flips it to a plain case. A companion case checks the request reached
 * the handler (no 401, no 5xx), so it cannot "fail" for a fixture reason.
 */
export interface KnownFailing {
  /** Issue that tracks the fix. */
  issue: string;
  /** The wrong behaviour observed today. */
  reason: string;
}

export interface CrossTenantCase<C extends MatrixContext> {
  label: string;
  /** Request made as tenant A's `as` persona that references tenant B. */
  request: (ctx: C) => { path?: string; body?: unknown };
  /** Default 404 (no existence oracle); 200 for lists that must omit B. */
  expect?: number;
  /** Default `admin`: the most privileged caller in tenant A. */
  as?: Persona;
  /** Checks that tenant B's rows are unchanged, via the superuser pool. */
  verify?: (ctx: C) => void | Promise<void>;
  knownFailing?: KnownFailing;
}

export interface EndpointSpec<C extends MatrixContext> {
  method: Method;
  /** Route template as mounted, e.g. `/v1/org/departments/:id/coverage`. */
  route: string;
  /** Concrete path in tenant A. */
  path: (ctx: C) => string;
  /** A body that passes validation (sent on 401 and 403 cases too). */
  validBody?: (ctx: C) => unknown;
  /** A body that fails validation; expects 400 or 422 from an allowed role. */
  invalidBody?: (ctx: C) => unknown;
  /** Send `{` and expect 400 MALFORMED_JSON, never 500. */
  malformedJson?: boolean;
  /** Personas expected to succeed. */
  allow: readonly Persona[];
  /** Personas expected to get 403. */
  deny: readonly Persona[];
  success: {
    status: number;
    assert?: (body: unknown, ctx: C, who: FixturePerson) => void;
  };
  crossTenant: readonly CrossTenantCase<C>[];
}

/**
 * Strings that identify tenant B: org id, name and slug, people, employees,
 * emails, row ids and the tenant-unique row labels. Person display names are
 * not markers: both tenants share "Fixture report" etc. on purpose (the bulk
 * payslip matrix relies on it), so a names-only person leak is caught by the
 * email and id markers that every person payload carries.
 */
export function tenantMarkers(
  tenant: ScopedOrgFixture,
  resources?: TenantResources,
): string[] {
  const people = PERSONAS.map((p) => tenant[p]);
  return [
    tenant.orgId,
    tenant.orgName,
    tenant.orgSlug,
    ...people.flatMap((p) => [p.id, p.employeeId, p.email]),
    ...Object.values(tenantResourceLabels(tenant.orgId)),
    ...(resources ? Object.values(resources) : []),
  ];
}

/**
 * Fails when `text` contains any of `markers`. Markers the caller itself
 * sent (`sent`, e.g. a foreign id in the path that a problem `instance`
 * echoes back) are not a leak and are ignored.
 */
export function expectNoLeak(
  text: string,
  markers: readonly string[],
  sent = "",
): void {
  const leaked = markers.filter(
    (m) => m.length > 0 && !sent.includes(m) && text.includes(m),
  );
  expect(leaked, "response contains another tenant's identifiers").toEqual([]);
}

function markersOf(ctx: MatrixContext): string[] {
  const rb = (ctx as Partial<TwoTenantContext>).rb;
  return tenantMarkers(ctx.b, rb);
}

function send(
  ctx: MatrixContext,
  method: Method,
  path: string,
  who: FixturePerson | null,
  body: unknown,
  raw?: string,
): Promise<Response> {
  const hasBody = method !== "GET" && (raw !== undefined || body !== undefined);
  const headers: Record<string, string> = who ? as(who, hasBody) : {};
  if (!who && hasBody) headers["Content-Type"] = "application/json";
  return Promise.resolve(
    ctx.app.request(path, {
      method,
      headers,
      ...(hasBody ? { body: raw ?? JSON.stringify(body) } : {}),
    }),
  );
}

/**
 * Registers the matrix for one route. `ctx` is read lazily, inside each case,
 * so it can be filled by a `beforeAll`.
 *
 * @example
 * describeEndpoint(() => ctx, {
 *   method: "GET", route: "/v1/org/departments",
 *   path: () => "/v1/org/departments",
 *   allow: ["admin"], deny: ["auditor"], success: { status: 200 },
 *   crossTenant: [{ label: "omits B", request: () => ({}), expect: 200 }],
 * });
 */
export function describeEndpoint<C extends MatrixContext>(
  ctx: () => C,
  spec: EndpointSpec<C>,
): void {
  const body = (c: C) => spec.validBody?.(c);

  describe(`${spec.method} ${spec.route}`, () => {
    it("returns 401 without a session", async () => {
      const c = ctx();
      const res = await send(c, spec.method, spec.path(c), null, body(c));
      expect(res.status).toBe(401);
    });

    for (const persona of spec.deny) {
      it(`returns 403 to ${persona}`, async () => {
        const c = ctx();
        const res = await send(
          c,
          spec.method,
          spec.path(c),
          c.a[persona],
          body(c),
        );
        expect(res.status).toBe(403);
        expectNoLeak(await res.text(), markersOf(c));
      });
    }

    for (const persona of spec.allow) {
      it(`succeeds for ${persona}`, async () => {
        const c = ctx();
        const who = c.a[persona];
        const res = await send(c, spec.method, spec.path(c), who, body(c));
        const text = await res.text();
        expect(res.status, text).toBe(spec.success.status);
        expectNoLeak(text, markersOf(c));
        spec.success.assert?.(text ? JSON.parse(text) : null, c, who);
      });
    }

    const validator = spec.allow[0];
    const invalidBody = spec.invalidBody;
    if (invalidBody && validator) {
      it(`rejects an invalid body with 400 or 422`, async () => {
        const c = ctx();
        const res = await send(
          c,
          spec.method,
          spec.path(c),
          c.a[validator],
          invalidBody(c),
        );
        expect([400, 422]).toContain(res.status);
      });
    }
    if (spec.malformedJson && validator) {
      it("rejects malformed JSON with 400", async () => {
        const c = ctx();
        const res = await send(
          c,
          spec.method,
          spec.path(c),
          c.a[validator],
          undefined,
          "{",
        );
        expect(res.status).toBe(400);
        expect(await res.json()).toMatchObject({ code: "MALFORMED_JSON" });
      });
    }

    for (const cross of spec.crossTenant) {
      const run = async (c: C) => {
        const req = cross.request(c);
        const path = req.path ?? spec.path(c);
        const payload = "body" in req ? req.body : body(c);
        const res = await send(
          c,
          spec.method,
          path,
          c.a[cross.as ?? "admin"],
          payload,
        );
        return { res, sent: path + JSON.stringify(payload ?? null) };
      };
      const title = `cross-tenant: ${cross.label} -> ${cross.expect ?? 404}`;
      const known = cross.knownFailing;
      const test = known ? it.fails : it;
      test(
        known ? `${title} [known failing: ${known.issue}]` : title,
        async () => {
          const c = ctx();
          const { res, sent } = await run(c);
          const text = await res.text();
          expect(res.status, text).toBe(cross.expect ?? 404);
          expectNoLeak(text, markersOf(c), sent);
          await cross.verify?.(c);
        },
      );
      if (known) {
        it(`cross-tenant: ${cross.label} reaches the handler`, async () => {
          const { res } = await run(ctx());
          expect(res.status).not.toBe(401);
          expect(res.status).toBeLessThan(500);
        });
      }
    }
  });
}

/**
 * Migrates a fresh database, seeds tenants A and B (each a
 * {@link ScopedOrgFixture} plus {@link TenantResources}) and builds the app on
 * the RLS-bound `librehr_app` pool, as in production. Throws without Docker:
 * a matrix must never fall back to fake SQL.
 */
export async function bootTwoTenantApp(
  deps: Partial<Omit<AppDependencies, "sql" | "authPort">> = {},
): Promise<TwoTenantContext> {
  const db = await getTestDatabase();
  if (!db) throw new Error("Docker or DATABASE_TEST_URL is required");
  await runMigrations(db.connectionString);
  const a = await seedScopedOrg(db.sql, "matrix-a");
  const b = await seedScopedOrg(db.sql, "matrix-b");
  const seal = {
    sealWebhookSecret: (o: string, id: string) => sealedWebhookSecret(o, id),
  };
  const ra = await seedTenantResources(db.sql, a, seal);
  const rb = await seedTenantResources(db.sql, b, seal);
  const appSql = await db.appSql();
  const app = createApp({
    rateLimitStore: isolatedRateLimitStore(appSql),
    ...deps,
    sql: appSql,
    authPort: fixtureAuthPort(PERSONAS.flatMap((p) => [a[p], b[p]])),
  });
  return { app, db, a, b, ra, rb };
}
