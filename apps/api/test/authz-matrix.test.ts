import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { Hono } from "hono";
import {
  tenantResourceLabels,
  type FixturePerson,
  type FixtureRole,
  type ScopedOrgFixture,
} from "@librehr/testing";
import {
  describeEndpoint,
  expectNoLeak,
  PERSONAS,
  tenantMarkers,
  type MatrixContext,
} from "./support/authz-matrix.js";

// Unit test of the shared matrix helper (no database): the leak check must
// catch another tenant's identifiers, and the generated cases must detect a
// route that leaks.

function fakeOrg(label: string): ScopedOrgFixture {
  const orgId = randomUUID();
  const person = (name: string, role: FixtureRole): FixturePerson => ({
    id: randomUUID(),
    employeeId: randomUUID(),
    email: `${label}-${name}@fixture.invalid`,
    name,
    role,
    organizationId: orgId,
  });
  return {
    orgId,
    orgName: `Fixture ${label}`,
    orgSlug: `${label}-${orgId.slice(0, 8)}`,
    admin: person("admin", "admin"),
    manager: person("manager", "manager"),
    report: person("report", "employee"),
    peer: person("peer", "employee"),
    auditor: person("auditor", "auditor"),
  };
}

const a = fakeOrg("a");
const b = fakeOrg("b");
const people = new Map(
  PERSONAS.flatMap((p) => [a[p], b[p]]).map((p) => [p.id, p]),
);

/** Minimal route: admins only, owns "items" per org, optionally leaky. */
function fakeApp(leak: boolean) {
  const app = new Hono();
  app.post("/v1/items/:id", async (c) => {
    const token = c.req.header("Authorization")?.replace("Bearer ", "");
    const user = token ? people.get(token) : undefined;
    if (!user) return c.json({ code: "UNAUTHORIZED" }, 401);
    if (user.role !== "admin") return c.json({ code: "FORBIDDEN" }, 403);
    const body = (await c.req.json()) as { name?: string };
    if (!body.name) return c.json({ code: "VALIDATION_FAILED" }, 400);
    const id = c.req.param("id");
    if (id === b.orgId) {
      // A leaky route answers with tenant B's data instead of a 404.
      return leak
        ? c.json({ owner: b.admin.email }, 404)
        : c.json({ code: "NOT_FOUND", instance: c.req.path }, 404);
    }
    return c.json({ id, organizationId: user.organizationId }, 201);
  });
  return app;
}

describe("expectNoLeak", () => {
  const markers = tenantMarkers(b);

  it("lists the org, people, employees and emails of the tenant", () => {
    expect(markers).toContain(b.orgId);
    expect(markers).toContain(b.report.employeeId);
    expect(markers).toContain(b.peer.email);
    expect(markers).toContain(b.orgName);
    expect(markers).toContain(b.orgSlug);
    expect(markers).toContain(tenantResourceLabels(b.orgId).department);
    expect(markers).toHaveLength(3 + PERSONAS.length * 3 + 5);
  });

  it("fails when a response contains another tenant's identifier", () => {
    expect(() =>
      expectNoLeak(JSON.stringify({ email: b.auditor.email }), markers),
    ).toThrow(/another tenant/);
    expect(() => expectNoLeak(`manager=${b.manager.id}`, markers)).toThrow();
  });

  it("passes a clean response and ignores ids the caller sent", () => {
    expect(() =>
      expectNoLeak(JSON.stringify({ email: a.admin.email }), markers),
    ).not.toThrow();
    const echoed = JSON.stringify({ instance: `/v1/items/${b.orgId}` });
    expect(() =>
      expectNoLeak(echoed, markers, `/v1/items/${b.orgId}`),
    ).not.toThrow();
  });
});

describe("describeEndpoint on a correct route", () => {
  const ctx: MatrixContext = { app: fakeApp(false), a, b };
  describeEndpoint(() => ctx, {
    method: "POST",
    route: "/v1/items/:id",
    path: (c) => `/v1/items/${c.a.orgId}`,
    validBody: () => ({ name: "Item" }),
    invalidBody: () => ({}),
    allow: ["admin"],
    deny: ["manager", "report", "peer", "auditor"],
    success: {
      status: 201,
      assert: (body, c) =>
        expect(body).toMatchObject({ organizationId: c.a.orgId }),
    },
    crossTenant: [
      {
        label: "item of tenant B",
        request: (c) => ({ path: `/v1/items/${c.b.orgId}` }),
      },
    ],
  });
});

describe("describeEndpoint on a leaky route", () => {
  const ctx: MatrixContext = { app: fakeApp(true), a, b };
  // The cross-tenant case must fail (it.fails passes only if it throws):
  // the 404 carries tenant B's email.
  describeEndpoint(() => ctx, {
    method: "POST",
    route: "/v1/items/:id",
    path: (c) => `/v1/items/${c.a.orgId}`,
    validBody: () => ({ name: "Item" }),
    allow: ["admin"],
    deny: [],
    success: { status: 201 },
    crossTenant: [
      {
        label: "item of tenant B",
        request: (c) => ({ path: `/v1/items/${c.b.orgId}` }),
        knownFailing: { issue: "unit-test", reason: "leaks B's email" },
      },
    ],
  });
});
