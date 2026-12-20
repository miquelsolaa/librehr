import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import {
  normalizePatScopes,
  patScopeAllows,
  requireInteractiveSession,
} from "../src/middleware/pat-scopes.js";
import { errorHandler } from "../src/middleware/error-handler.js";

describe("personal access token scopes (ADM-006)", () => {
  it("limits read tokens to safe methods", () => {
    expect(patScopeAllows(["read"], "GET", "/v1/employees")).toBe(true);
    // SEC-8: paths outside /v1 are refused for any token scope.
    expect(patScopeAllows(["admin"], "GET", "/health")).toBe(false);
    expect(patScopeAllows(["admin"], "GET", "/")).toBe(false);
    expect(patScopeAllows(["read"], "POST", "/v1/leave/requests")).toBe(false);
    expect(patScopeAllows(["read"], "PATCH", "/v1/employees/x")).toBe(false);
  });

  it("lets write tokens change data outside admin route groups", () => {
    expect(patScopeAllows(["write"], "POST", "/v1/leave/requests")).toBe(true);
    expect(patScopeAllows(["write"], "GET", "/v1/audit")).toBe(false);
    expect(patScopeAllows(["write"], "POST", "/v1/employees/import")).toBe(
      false,
    );
    expect(patScopeAllows(["write"], "POST", "/v1/employees/abc/reveal")).toBe(
      false,
    );
  });

  // Audit: the admin-only handling was a deny-list, so anything it did not
  // name was open to a write (or read) token of an administrator.
  it("keeps administration and bulk exports away from read and write tokens", () => {
    const rw = ["read", "write"];
    for (const [method, path] of [
      ["PATCH", "/v1/settings/retention"],
      ["GET", "/v1/settings/retention"],
      ["PATCH", "/v1/settings/working-time"],
      ["GET", "/v1/settings/working-time"],
      ["POST", "/v1/employees/abc/memberships"],
      ["PATCH", "/v1/employees/abc/memberships/def"],
      ["POST", "/v1/leave/policies"],
      ["PATCH", "/v1/leave/policies/abc"],
      ["PATCH", "/v1/employees/abc"],
      ["POST", "/v1/employees"],
      ["GET", "/v1/employees/export"],
      ["GET", "/v1/time/export"],
      ["PATCH", "/v1/org"],
      ["POST", "/v1/time/kiosk/clock"],
      ["PATCH", "/v1/people/abc/pin"],
      ["GET", "/v1/documents/abc/download"],
    ] as const) {
      expect(patScopeAllows(rw, method, path), `${method} ${path}`).toBe(false);
    }
    expect(patScopeAllows(["admin"], "PATCH", "/v1/employees/abc")).toBe(true);
    expect(patScopeAllows(["admin"], "GET", "/v1/employees/export")).toBe(true);
    // Never with a token, whatever its scopes.
    expect(patScopeAllows(["admin"], "PATCH", "/v1/settings/retention")).toBe(
      false,
    );
    expect(
      patScopeAllows(["admin"], "PATCH", "/v1/settings/working-time"),
    ).toBe(false);
    expect(patScopeAllows(["admin"], "POST", "/v1/time/kiosk/clock")).toBe(
      false,
    );
  });

  it("refuses a route nobody classified, for every scope", () => {
    const all = ["read", "write", "admin"];
    expect(patScopeAllows(all, "GET", "/v1/brand-new")).toBe(false);
    expect(patScopeAllows(all, "POST", "/v1/employees/abc/brand-new")).toBe(
      false,
    );
    expect(patScopeAllows(["read"], "HEAD", "/v1/employees")).toBe(true);
  });

  it("requires the admin scope for admin route groups", () => {
    expect(patScopeAllows(["admin"], "GET", "/v1/audit")).toBe(true);
    expect(patScopeAllows(["admin"], "GET", "/v1/employees/a/dsr-export")).toBe(
      true,
    );
  });

  it("never reaches credential or account-security endpoints", () => {
    for (const path of [
      "/v1/tokens",
      "/v1/auth/2fa/disable",
      "/v1/settings/security",
      "/v1/kiosks",
      "/v1/kiosks/x/access",
      "/v1/kiosks/invitations/x",
      "/v1/auditors",
      "/v1/auditors/x/access",
      "/v1/sso/config",
      "/v1/setup",
      "/v1/org/setup-wizard",
    ]) {
      expect(patScopeAllows(["read", "write", "admin"], "GET", path)).toBe(
        false,
      );
    }
  });

  it("grants nothing for unknown or malformed scopes", () => {
    expect(patScopeAllows(["everything"], "GET", "/v1/employees")).toBe(false);
    expect(normalizePatScopes('["read"]')).toEqual(["read"]);
    expect(normalizePatScopes("not json")).toEqual([]);
    expect(normalizePatScopes({ read: true })).toEqual([]);
  });
});

// TIM-008, issue #35: routes where only some requests are interactive-only.
describe("requireInteractiveSession", () => {
  const appWith = (patId: string | undefined) => {
    const app = new Hono();
    app.use("*", async (c, next) => {
      if (patId)
        (c.set as (key: string, value: unknown) => void)("patId", patId);
      await next();
    });
    app.post("/x", (c) => {
      requireInteractiveSession(c);
      return c.json({ ok: true });
    });
    app.onError(errorHandler);
    return app;
  };

  it("lets a session request through", async () => {
    expect(
      (await appWith(undefined).request("/x", { method: "POST" })).status,
    ).toBe(200);
  });

  it("refuses a token request with the interactive-only problem", async () => {
    const res = await appWith("pat-id").request("/x", { method: "POST" });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({
      code: "TOKEN_SCOPE_INSUFFICIENT",
    });
  });
});
