import type { Sql } from "postgres";
import { describe, expect, it } from "vitest";
import type { ProblemDetails } from "@librehr/contracts";
import { createApp } from "../src/app.js";
import {
  businessEdition,
  hasBusinessEdition,
} from "./support/business-edition.js";
import { fixtureAuthPort } from "./support/fixture-app.js";

// Licence and route registration are evaluated without tenant data.
const SSO_ROUTES = [
  ["GET", "/v1/sso/config"],
  ["POST", "/v1/sso/config"],
  ["POST", "/v1/sso/authorize"],
  ["GET", "/v1/sso/callback"],
] as const;

async function requestSso(
  app: ReturnType<typeof createApp>,
  method: string,
  path: string,
) {
  const res = await app.request(path, {
    method,
    headers: { "Content-Type": "application/json" },
    ...(method === "POST" ? { body: "{}" } : {}),
  });
  return { status: res.status, body: (await res.json()) as ProblemDetails };
}

// Reading the stored configuration stays in Community (LIC-003); see below.
const LICENSED_ONLY_ROUTES = SSO_ROUTES.filter(
  ([method, path]) => !(method === "GET" && path === "/v1/sso/config"),
);

describe("SSO needs a Business licence (LIC-003, AUTH-004)", () => {
  it.each(LICENSED_ONLY_ROUTES)(
    "%s %s returns 403 LICENSE_REQUIRED in Community",
    async (method, path) => {
      const app = createApp({
        sql: {} as unknown as Sql,
        // Production refuses to start without one (rate-limit key hashing).
        sessionSecret: "test-session-secret-with-at-least-32-chars",
        authPort: fixtureAuthPort([]),
        config: { nodeEnv: "production" },
      });
      const { status, body } = await requestSso(app, method, path);
      expect(status).toBe(403);
      expect(body.code).toBe("LICENSE_REQUIRED");
    },
  );

  it("stays LICENSE_REQUIRED with a licence that does not grant sso", async () => {
    const edition = businessEdition(["something-else"]);
    const app = createApp({
      sql: {} as unknown as Sql,
      // Production refuses to start without one (rate-limit key hashing).
      sessionSecret: "test-session-secret-with-at-least-32-chars",
      authPort: fixtureAuthPort([]),
      config: { nodeEnv: "production" },
      license: edition.license,
      extensions: edition.extensions,
    });
    const { status, body } = await requestSso(app, "POST", "/v1/sso/config");
    expect(status).toBe(403);
    expect(body.code).toBe("LICENSE_REQUIRED");
  });
});

describe.skipIf(!hasBusinessEdition)(
  "Licensed SSO needs no other switch (AUTH-004)",
  () => {
    const edition = businessEdition();
    const app = createApp({
      sql: {} as unknown as Sql,
      // Production refuses to start without one (rate-limit key hashing).
      sessionSecret: "test-session-secret-with-at-least-32-chars",
      authPort: fixtureAuthPort([]),
      // SSO_ENABLED is no longer read: the licence alone mounts the routes.
      config: { nodeEnv: "production" },
      license: edition.license,
      extensions: edition.extensions,
    });

    it("mounts the routes, which ask for authentication", async () => {
      const { status, body } = await requestSso(app, "GET", "/v1/sso/config");
      expect(status).toBe(401);
      expect(body.code).not.toBe("SSO_DISABLED");
    });
  },
);
