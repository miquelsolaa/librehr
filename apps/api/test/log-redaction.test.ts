import { Writable } from "node:stream";
import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import { errorHandler } from "../src/middleware/error-handler.js";
import {
  createLogger,
  logger,
  loggerMiddleware,
} from "../src/middleware/logger.js";
import { requestIdMiddleware } from "../src/middleware/request-id.js";

// PRD §8 (PII-free logs): request logs must never carry a bearer credential
// such as the raw invitation token in GET /v1/invitations/:token.
const TOKEN = "a".repeat(32) + "0123456789abcdef0123456789abcdef";

function buildApp() {
  const app = new Hono();
  app.use("*", requestIdMiddleware);
  app.use("*", loggerMiddleware);
  const v1 = new Hono();
  v1.get("/invitations/:token", (c) => c.json({ ok: true }));
  v1.get("/invitations/:token/boom", () => {
    throw new Error("database exploded");
  });
  app.route("/v1", v1);
  app.onError(errorHandler);
  return app;
}

function captured(spy: { mock: { calls: unknown[][] } }) {
  return spy.mock.calls.map((call) => call[0] as Record<string, unknown>);
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("request logging", () => {
  it("logs the route template instead of a token in the path", async () => {
    const info = vi.spyOn(logger, "info").mockImplementation(() => undefined);
    const res = await buildApp().request(`/v1/invitations/${TOKEN}`);
    expect(res.status).toBe(200);

    const [entry] = captured(info);
    expect(entry).toMatchObject({
      method: "GET",
      path: "/v1/invitations/:token",
      status: 200,
    });
    expect(typeof entry?.["requestId"]).toBe("string");
    expect(JSON.stringify(captured(info))).not.toContain(TOKEN);
  });

  it("logs the route template when a handler fails with a 500", async () => {
    const info = vi.spyOn(logger, "info").mockImplementation(() => undefined);
    const error = vi.spyOn(logger, "error").mockImplementation(() => undefined);
    const res = await buildApp().request(`/v1/invitations/${TOKEN}/boom`);
    expect(res.status).toBe(500);

    expect(captured(error)[0]).toMatchObject({
      method: "GET",
      path: "/v1/invitations/:token/boom",
      errorName: "Error",
    });
    expect(captured(info)[0]).toMatchObject({
      path: "/v1/invitations/:token/boom",
      status: 500,
    });
    const logged = JSON.stringify([...captured(error), ...captured(info)]);
    expect(logged).not.toContain(TOKEN);
  });

  it("logs 'unmatched' for a 404 that matched no route", async () => {
    const info = vi.spyOn(logger, "info").mockImplementation(() => undefined);
    const res = await buildApp().request(`/v1/nowhere/${TOKEN}`);
    expect(res.status).toBe(404);

    expect(captured(info)[0]).toMatchObject({
      method: "GET",
      path: "unmatched",
      status: 404,
    });
    expect(JSON.stringify(captured(info))).not.toContain(TOKEN);
  });
});

describe("logger redaction", () => {
  it("censors credential fields wherever they are logged", () => {
    const lines: string[] = [];
    const sink = new Writable({
      write(chunk: Buffer, _encoding, callback) {
        lines.push(chunk.toString());
        callback();
      },
    });
    const log = createLogger(sink);
    log.info({
      authorization: "Bearer secret-bearer",
      cookie: "session=secret-cookie",
      token: "secret-token",
      password: "secret-password",
      headers: {
        authorization: "Bearer nested-bearer",
        cookie: "nested-cookie",
      },
      body: { token: "nested-token", password: "nested-password" },
      status: 200,
    });

    const [line] = lines;
    expect(line).toBeDefined();
    for (const secret of [
      "secret-bearer",
      "secret-cookie",
      "secret-token",
      "secret-password",
      "nested-bearer",
      "nested-cookie",
      "nested-token",
      "nested-password",
    ]) {
      expect(line).not.toContain(secret);
    }
    expect(JSON.parse(line ?? "{}")).toMatchObject({ status: 200 });
  });
});
