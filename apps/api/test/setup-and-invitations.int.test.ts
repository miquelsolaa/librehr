import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { getTestDatabase, type TestDatabase } from "@librehr/testing";
import { runMigrations } from "@librehr/db/migrate";
import { createApp } from "../src/app.js";
import { isolatedRateLimitStore } from "./support/rate-limit.js";
import { TEST_SETUP_TOKEN, setupTokenHeaders } from "./support/setup-token.js";
import { fixtureAuthPort } from "./support/fixture-app.js";
import type { ProblemDetails } from "@librehr/contracts";

describe("Setup Wizard & Invitations API (ORG-001, AUTH-005)", () => {
  let db: TestDatabase;
  let app: ReturnType<typeof createApp>;

  beforeAll(async () => {
    const database = await getTestDatabase();
    if (!database) throw new Error("Docker is required for setup route tests");
    db = database;
    await runMigrations(db.connectionString);
    const sql = await db.appSql();
    app = createApp({
      sql,
      rateLimitStore: isolatedRateLimitStore(sql),
      authPort: fixtureAuthPort([]),
      setupToken: TEST_SETUP_TOKEN,
    });
  }, 60_000);

  afterAll(async () => {
    await db?.close();
  });

  it("validates setup wizard payload constraints", async () => {
    const res = await app.request("/v1/org/setup-wizard", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...setupTokenHeaders },
      body: JSON.stringify({
        orgName: "A", // min 2
        orgSlug: "Invalid Slug with spaces",
        adminName: "",
        adminEmail: "not-an-email",
        adminPassword: "short",
      }),
    });

    expect(res.status).toBe(400);
    const prob = (await res.json()) as ProblemDetails;
    expect(prob.code).toBe("VALIDATION_FAILED");
  });

  it("returns 404 for invalid invitation token", async () => {
    const res = await app.request(
      "/v1/invitations/non-existent-token-1234567890",
    );
    expect(res.status).toBe(404);
  });
});
