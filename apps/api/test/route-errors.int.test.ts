import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getTestDatabase, type TestDatabase } from "@librehr/testing";
import { runMigrations } from "@librehr/db/migrate";
import type { AuthUser } from "@librehr/contracts";
import type { AuthPort } from "../src/ports/auth.js";
import { createApp } from "../src/app.js";
import { TEST_SETUP_TOKEN, setupTokenHeaders } from "./support/setup-token.js";

const org = "10000000-0000-0000-0000-000000000301";
const admin: AuthUser = {
  id: "10000000-0000-0000-0000-000000000302",
  email: "admin@route-errors.invalid",
  name: "Admin",
  role: "admin",
  organizationId: org,
};
const auth: AuthPort = {
  async verifyCredentials() {
    return null;
  },
  async createSession(user: AuthUser) {
    return { user, token: "admin", expiresAt: new Date(Date.now() + 60000) };
  },
  async getSession(token) {
    return token === "admin"
      ? { user: admin, token, expiresAt: new Date(Date.now() + 60000) }
      : null;
  },
  async revokeSession() {},
};
const unknownId = "6f1c2a4e-8b3d-4c5e-9f7a-1b2c3d4e5f60";

describe("typed route errors against Postgres", () => {
  let db: TestDatabase;
  let app: ReturnType<typeof createApp>;

  beforeAll(async () => {
    const database = await getTestDatabase();
    if (!database) throw new Error("Docker is required for route error tests");
    db = database;
    await runMigrations(db.connectionString);
    await db.sql`INSERT INTO organizations (id, name, slug) VALUES (${org}, 'Errors', 'route-errors-test')`;
    await db.sql`INSERT INTO users (id, email, name) VALUES (${admin.id}, ${admin.email}, ${admin.name})`;
    app = createApp({
      sql: await db.appSql(),
      authPort: auth,
      // The setup wizard checks its token before it reads the body.
      setupToken: TEST_SETUP_TOKEN,
    });
  }, 30000);
  afterAll(async () => {
    if (db) await db.close();
  });

  const send = (method: string, path: string, body?: string) =>
    app.request(path, {
      method,
      headers: {
        Authorization: "Bearer admin",
        "Content-Type": "application/json",
        ...setupTokenHeaders,
      },
      ...(body === undefined ? {} : { body }),
    });

  it("returns 404 problem+json when instantiating a checklist for an unknown employee", async () => {
    const res = await send(
      "POST",
      "/v1/checklists/instances",
      JSON.stringify({
        templateId: unknownId,
        employeeId: unknownId,
        baseDate: "2026-01-01",
      }),
    );
    expect(res.status).toBe(404);
    expect(res.headers.get("content-type")).toContain(
      "application/problem+json",
    );
    expect(await res.json()).toMatchObject({ code: "NOT_FOUND" });
  });

  it("returns 404 when generating a roster for an unknown shift pattern", async () => {
    const res = await send(
      "POST",
      "/v1/shifts/generate-roster",
      JSON.stringify({
        patternId: unknownId,
        anchorDate: "2026-01-01",
        startDate: "2026-01-01",
        endDate: "2026-01-07",
        employeeIds: [],
      }),
    );
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ code: "PATTERN_NOT_FOUND" });
  });

  it("returns 400 for malformed JSON on a calendar route", async () => {
    const res = await send("POST", "/v1/calendar/holidays", "{not json");
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: "MALFORMED_JSON" });
  });

  it("returns 404 instead of a database error for a malformed holiday id", async () => {
    const res = await send("DELETE", "/v1/calendar/holidays/not-a-uuid");
    expect(res.status).toBe(404);
  });

  it("returns 400 instead of a database error for invalid audit filters", async () => {
    expect((await send("GET", "/v1/audit?limit=abc")).status).toBe(400);
    expect((await send("GET", "/v1/audit?actorId=nope")).status).toBe(400);
    expect((await send("GET", "/v1/audit?actorId=&limit=5")).status).toBe(200);
  });
  // Every route that used to call c.req.json() bare (or hand-roll the parse)
  // must answer malformed JSON with a 400 problem, never a 500.
  const malformedJsonRoutes: Array<[string, string]> = [
    ["POST", "/v1/employees"],
    ["PATCH", `/v1/employees/${unknownId}`],
    ["POST", `/v1/employees/${unknownId}/terminate`],
    ["POST", `/v1/employees/${unknownId}/reveal`],
    ["POST", `/v1/people/${unknownId}/emergency-contacts`],
    ["PATCH", `/v1/people/${unknownId}/self-service`],
    ["PATCH", `/v1/people/${unknownId}/pin`],
    ["POST", "/v1/webhooks"],
    ["PATCH", `/v1/webhooks/${unknownId}`],
    ["POST", "/v1/tokens"],
    ["POST", "/v1/org/legal-entities"],
    ["POST", "/v1/org/locations"],
    ["POST", "/v1/invitations"],
    ["POST", "/v1/invitations/accept"],
    ["POST", "/v1/custom-fields"],
    ["POST", "/v1/org/departments"],
    ["PUT", `/v1/org/departments/${unknownId}/coverage`],
    ["POST", "/v1/documents"],
    ["POST", "/v1/documents/payslips/bulk"],
    ["POST", "/v1/documents/templates"],
    ["POST", `/v1/documents/templates/${unknownId}/render`],
    ["PATCH", "/v1/settings/security"],
    ["POST", "/v1/org/setup-wizard"],
  ];

  it.each(malformedJsonRoutes)(
    "returns 400 MALFORMED_JSON for %s %s with a malformed body",
    async (method, path) => {
      const res = await send(method, path, "{bad");
      expect(res.status).toBe(400);
      expect(res.headers.get("content-type")).toContain(
        "application/problem+json",
      );
      const body = (await res.json()) as Record<string, unknown>;
      expect(body).toMatchObject({ code: "MALFORMED_JSON" });
      expect(JSON.stringify(body)).not.toMatch(/Unexpected|position/);
    },
  );

  // Path ids that are not UUIDs cannot match any row: 404, never a uuid cast
  // error (500).
  const malformedIdRoutes: Array<[string, string, string?]> = [
    ["PATCH", "/v1/employees/not-a-uuid", "{}"],
    ["POST", "/v1/employees/not-a-uuid/terminate", "{}"],
    ["POST", "/v1/employees/not-a-uuid/reveal", "{}"],
    ["PATCH", "/v1/people/not-a-uuid/self-service", "{}"],
    ["PATCH", "/v1/people/not-a-uuid/pin", '{"pin":"1234"}'],
    ["PATCH", "/v1/webhooks/not-a-uuid", "{}"],
    ["DELETE", "/v1/webhooks/not-a-uuid"],
    ["POST", "/v1/webhooks/not-a-uuid/test"],
    ["DELETE", "/v1/tokens/x"],
    ["DELETE", "/v1/custom-fields/not-a-uuid"],
    ["DELETE", "/v1/documents/templates/not-a-uuid"],
    ["POST", "/v1/leave/requests/not-a-uuid/decide", '{"decision":"approve"}'],
    ["POST", "/v1/leave/requests/not-a-uuid/cancel"],
  ];

  it.each(malformedIdRoutes)(
    "returns 404 for %s %s with a malformed id",
    async (method, path, body) => {
      const res = await send(method, path, body);
      expect(res.status).toBe(404);
      expect(res.headers.get("content-type")).toContain(
        "application/problem+json",
      );
    },
  );

  // Query values that are malformed or out of range are a 400 problem.
  const badQueries = [
    "/v1/leave/requests?year=abc",
    "/v1/leave/requests?year=1999",
    "/v1/leave/requests?status=nope",
    "/v1/leave/requests?employeeId=x",
    "/v1/leave/balance?employeeId=x",
    "/v1/leave/blackouts?departmentId=x",
    "/v1/leave/delegations?employeeId=x",
    "/v1/notifications?limit=100000",
    "/v1/notifications?limit=abc",
    "/v1/notifications?limit=0",
    "/v1/checklists/templates?type=nope",
    "/v1/checklists/instances?status=nope",
    "/v1/documents?employeeId=x",
    "/v1/documents?category=nope",
    "/v1/documents?isCompanyWide=maybe",
    "/v1/time/corrections?employeeId=x",
    "/v1/time/corrections?status=nope",
    "/v1/time/time-bank?employeeId=x",
    "/v1/shifts/assignments?employeeId=x",
    "/v1/shifts/assignments?startDate=2026-13",
    "/v1/shifts/assignments?endDate=tomorrow",
    "/v1/shifts/swaps?status=nope",
  ];

  it.each(badQueries)("returns 400 for GET %s", async (path) => {
    const res = await send("GET", path);
    expect(res.status).toBe(400);
    expect(res.headers.get("content-type")).toContain(
      "application/problem+json",
    );
    expect(await res.json()).toMatchObject({ code: "VALIDATION_ERROR" });
  });

  it("keeps valid and empty query filters working", async () => {
    for (const path of [
      "/v1/leave/requests?year=2026&status=pending",
      `/v1/leave/requests?employeeId=${unknownId}`,
      "/v1/leave/requests?status=",
      "/v1/notifications?limit=5",
      "/v1/checklists/templates?type=onboarding",
      "/v1/documents?isCompanyWide=true&category=contracts",
      "/v1/time/corrections?status=pending",
      "/v1/shifts/swaps?status=approved",
      "/v1/shifts/assignments?startDate=2026-01-01&endDate=2026-01-31",
    ]) {
      const res = await send("GET", path);
      expect(res.status, path).toBe(200);
    }
  });

  it("defaults the notifications limit to 30", async () => {
    await db.sql`
      INSERT INTO notifications (organization_id, user_id, title, body, category)
      SELECT ${org}, ${admin.id}, 'n' || g, 'b', 'system'
      FROM generate_series(1, 35) AS g`;
    const res = await send("GET", "/v1/notifications");
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      items: unknown[];
      unreadCount: number;
    };
    expect(body.items).toHaveLength(30);
    expect(body.unreadCount).toBe(35);
  });
});
