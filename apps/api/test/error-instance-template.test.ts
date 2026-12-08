import { describe, expect, it } from "vitest";
import { Hono } from "hono";
import { NotFoundError, ValidationError } from "../src/errors/index.js";
import { errorHandler } from "../src/middleware/error-handler.js";

// PRIV-9: the problem `instance` names the route template. A path parameter
// can be a bearer credential (an invitation token), so it must never be echoed.
describe("error responses name the route template (PRIV-9)", () => {
  const app = new Hono();
  app.onError(errorHandler);
  app.get("/invite/:token", () => {
    throw new NotFoundError();
  });
  app.post("/things/:id", () => {
    throw new ValidationError();
  });

  it("does not echo a path parameter that is a credential", async () => {
    const res = await app.request("/invite/SECRET-TOKEN-123");
    const body = (await res.json()) as Record<string, unknown>;
    expect(body["instance"]).toBe("/invite/:token");
    expect(JSON.stringify(body)).not.toContain("SECRET-TOKEN-123");
  });

  it("uses the template for validation errors too", async () => {
    const res = await app.request("/things/abc-123", { method: "POST" });
    const body = (await res.json()) as Record<string, unknown>;
    expect(body["instance"]).toBe("/things/:id");
    expect(JSON.stringify(body)).not.toContain("abc-123");
  });
});
