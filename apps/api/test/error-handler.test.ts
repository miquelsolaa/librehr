import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { describe, expect, it, vi } from "vitest";
import { EncryptedColumnError } from "@librehr/db";
import { logger } from "../src/middleware/logger.js";
import { errorHandler } from "../src/middleware/error-handler.js";
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  SsoRequiredError,
  UnauthorizedError,
  ValidationError,
  type AppError,
} from "../src/errors/index.js";

function appThrowing(error: unknown) {
  const app = new Hono();
  app.get("/boom", () => {
    throw error;
  });
  app.onError(errorHandler);
  return app;
}

async function problemFor(error: unknown) {
  const res = await appThrowing(error).request("/boom");
  const body = (await res.json()) as Record<string, unknown>;
  return { res, body };
}

describe("errorHandler", () => {
  const cases: Array<[string, AppError, number, string]> = [
    ["NotFoundError", new NotFoundError(), 404, "NOT_FOUND"],
    ["UnauthorizedError", new UnauthorizedError(), 401, "UNAUTHORIZED"],
    ["ForbiddenError", new ForbiddenError(), 403, "FORBIDDEN"],
    ["ConflictError", new ConflictError(), 409, "CONFLICT"],
    [
      "SsoRequiredError (AUTH-004)",
      new SsoRequiredError(),
      403,
      "SSO_REQUIRED",
    ],
    ["ValidationError", new ValidationError(), 400, "VALIDATION_ERROR"],
    [
      "ValidationError (422)",
      new ValidationError({ status: 422 }),
      422,
      "VALIDATION_ERROR",
    ],
  ];

  it.each(cases)(
    "maps %s to a problem+json response",
    async (_name, error, status, code) => {
      const { res, body } = await problemFor(error);
      expect(res.status).toBe(status);
      expect(res.headers.get("content-type")).toContain(
        "application/problem+json",
      );
      expect(body).toMatchObject({
        type: "about:blank",
        status,
        code,
        instance: "/boom",
      });
      expect(typeof body["title"]).toBe("string");
      expect(JSON.stringify(body)).not.toContain("error-handler.test");
      expect(body).not.toHaveProperty("stack");
    },
  );

  it("exposes the safe detail and code chosen by the thrower", async () => {
    const { body } = await problemFor(
      new NotFoundError({ detail: "Employee not found", code: "EMP_404" }),
    );
    expect(body).toMatchObject({
      detail: "Employee not found",
      code: "EMP_404",
    });
  });

  it("includes sanitized field issues for ValidationError.fromZod", async () => {
    const parsed = z
      .object({ email: z.string().email() })
      .safeParse({ email: "secret-value" });
    if (parsed.success) throw new Error("expected parse failure");
    const { res, body } = await problemFor(
      ValidationError.fromZod(parsed.error),
    );
    expect(res.status).toBe(400);
    expect(body["errors"]).toEqual([
      { field: "email", message: "Invalid email address" },
    ]);
    expect(JSON.stringify(body)).not.toContain("secret-value");
  });

  it("keeps mapping raw ZodErrors to 400", async () => {
    const parsed = z.object({ n: z.number() }).safeParse({});
    if (parsed.success) throw new Error("expected parse failure");
    const { res, body } = await problemFor(parsed.error);
    expect(res.status).toBe(400);
    expect(body).toMatchObject({ code: "VALIDATION_ERROR" });
  });

  it("returns a generic 500 for unknown errors without leaking details", async () => {
    const leaky = new Error("duplicate key value violates users_email_key");
    const { res, body } = await problemFor(leaky);
    expect(res.status).toBe(500);
    expect(res.headers.get("content-type")).toContain(
      "application/problem+json",
    );
    expect(body).toMatchObject({ code: "INTERNAL_ERROR" });
    const serialized = JSON.stringify(body);
    expect(serialized).not.toContain("users_email_key");
    expect(serialized).not.toContain("error-handler.test");
  });
  describe("malformed request bodies", () => {
    function appParsingBody(error: unknown) {
      const app = new Hono();
      app.post("/body", () => {
        throw error;
      });
      app.get("/body", () => {
        throw error;
      });
      app.onError(errorHandler);
      return app;
    }

    it("maps a body SyntaxError to 400 MALFORMED_JSON without leaking the parser message", async () => {
      const app = appParsingBody(
        new SyntaxError("Unexpected token b in JSON at position 1: {bad"),
      );
      const res = await app.request("/body", { method: "POST", body: "{bad" });
      expect(res.status).toBe(400);
      expect(res.headers.get("content-type")).toContain(
        "application/problem+json",
      );
      const body = (await res.json()) as Record<string, unknown>;
      expect(body).toMatchObject({
        status: 400,
        code: "MALFORMED_JSON",
        detail: "Request body must be valid JSON",
        instance: "/body",
      });
      expect(JSON.stringify(body)).not.toContain("Unexpected token");
    });

    it("maps Hono's malformed-body HTTPException to 400 MALFORMED_JSON", async () => {
      const app = appParsingBody(
        new HTTPException(400, { message: "Malformed JSON in request body" }),
      );
      const res = await app.request("/body", { method: "POST", body: "{" });
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ code: "MALFORMED_JSON" });
    });

    it("keeps a SyntaxError outside body parsing (GET) as a generic 500", async () => {
      const app = appParsingBody(new SyntaxError("Unexpected end of input"));
      const res = await app.request("/body");
      expect(res.status).toBe(500);
      const body = (await res.json()) as Record<string, unknown>;
      expect(body).toMatchObject({ code: "INTERNAL_ERROR" });
      expect(JSON.stringify(body)).not.toContain("Unexpected end");
    });
  });

  it("maps an undecryptable column to a generic 500 and logs where (EMP-004)", async () => {
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => undefined);
    try {
      const rowId = "0c000000-0000-0000-0000-000000000001";
      const { res, body } = await problemFor(
        new EncryptedColumnError("ENVELOPE_AUTH_FAILED", {
          table: "employees",
          column: "national_id_encrypted",
          organizationId: "0c000000-0000-0000-0000-00000000000a",
          rowId,
        }),
      );
      expect(res.status).toBe(500);
      expect(body).toMatchObject({ code: "INTERNAL_ERROR" });
      const serialized = JSON.stringify(body);
      expect(serialized).not.toContain("national_id");
      expect(serialized).not.toContain(rowId);
      expect(serialized).not.toContain("ENVELOPE");
      expect(warn).toHaveBeenCalledWith(
        expect.objectContaining({
          errorCode: "ENVELOPE_AUTH_FAILED",
          table: "employees",
          column: "national_id_encrypted",
          rowId,
        }),
      );
    } finally {
      warn.mockRestore();
    }
  });
});
