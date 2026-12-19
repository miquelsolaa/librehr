import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { getTestDatabase, type TestDatabase } from "@librehr/testing";
import { createApp } from "../src/app.js";
import { runMigrations } from "@librehr/db/migrate";
import { fixtureAuthPort } from "./support/fixture-app.js";

describe("Health & OpenAPI Endpoints", () => {
  let db: TestDatabase | null = null;
  let app: ReturnType<typeof createApp>;

  beforeAll(async () => {
    db = await getTestDatabase();
    if (!db) throw new Error("Docker is required for health route tests");
    await runMigrations(db.connectionString);
    app = createApp({ sql: await db.appSql(), authPort: fixtureAuthPort([]) });
  }, 60_000);

  afterAll(async () => {
    if (db) await db.close();
  });

  it("GET /healthz returns 200 ok", async () => {
    const res = await app.request("/healthz");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { status: string };
    expect(body.status).toBe("ok");
  });

  it("GET /readyz returns readiness status", async () => {
    const res = await app.request("/readyz");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      status: "ready",
      database: "connected",
    });
  });

  it("GET /v1/openapi.json returns valid OpenAPI 3.1 schema", async () => {
    const res = await app.request("/v1/openapi.json");
    expect(res.status).toBe(200);
    const spec = (await res.json()) as {
      openapi: string;
      info: { title: string };
      paths?: Record<string, unknown>;
    };
    expect(spec.openapi).toMatch(/^3\./);
    // The generated document, not a stub: real title and real routes.
    expect(spec.info.title).toBe("LibreHR REST API");
    expect(Object.keys(spec.paths ?? {}).length).toBeGreaterThan(50);
    expect(spec.paths).toHaveProperty("/v1/documents");
  });
});
