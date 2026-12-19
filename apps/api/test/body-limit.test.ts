import { Hono, type Context } from "hono";
import { describe, expect, it } from "vitest";
import {
  PAYLOAD_TOO_LARGE_CODE,
  type ProblemDetails,
} from "@librehr/contracts";
import { MAX_FILE_SIZE_BYTES } from "@librehr/core";
import {
  BODY_LIMIT_OVERRIDES,
  createBodyLimitMiddleware,
  DEFAULT_BODY_LIMIT_BYTES,
  DOCUMENT_UPLOAD_BODY_LIMIT_BYTES,
} from "../src/middleware/body-limit.js";

const MIB = 1024 * 1024;

function buildApp() {
  const app = new Hono();
  app.use("*", createBodyLimitMiddleware());
  const v1 = new Hono();
  const echoSize = async (c: Context) =>
    c.json({ received: (await c.req.text()).length });
  v1.post("/documents", echoSize);
  v1.post("/documents/payslips/bulk", echoSize);
  v1.post("/employees/import", echoSize);
  v1.post("/documents/:id/versions", echoSize);
  v1.post("/documents/:id/acknowledge", echoSize);
  v1.post("/leave/requests", echoSize);
  v1.get("/documents", (c) => c.json({ ok: true }));
  app.route("/v1", v1);
  return app;
}

function jsonBody(bytes: number): string {
  // A JSON string literal of the requested total length.
  return JSON.stringify("x".repeat(Math.max(0, bytes - 2)));
}

/** A body sent without Content-Length, in 64 KiB chunks. */
function chunked(bytes: number): ReadableStream<Uint8Array> {
  const chunk = new Uint8Array(64 * 1024).fill(0x78);
  let sent = 0;
  return new ReadableStream({
    pull(controller) {
      if (sent >= bytes) {
        controller.close();
        return;
      }
      const size = Math.min(chunk.length, bytes - sent);
      controller.enqueue(chunk.subarray(0, size));
      sent += size;
    },
  });
}

async function expect413(res: Response) {
  expect(res.status).toBe(413);
  expect(res.headers.get("Content-Type")).toContain("application/problem+json");
  const problem = (await res.json()) as ProblemDetails;
  expect(problem).toMatchObject({
    status: 413,
    title: "Payload Too Large",
    code: PAYLOAD_TOO_LARGE_CODE,
  });
}

describe("request body limit", () => {
  it("derives the upload limit from the domain's decoded file size", () => {
    expect(DOCUMENT_UPLOAD_BODY_LIMIT_BYTES).toBeGreaterThanOrEqual(
      Math.ceil((MAX_FILE_SIZE_BYTES * 4) / 3),
    );
    expect(DOCUMENT_UPLOAD_BODY_LIMIT_BYTES).toBeLessThan(22 * MIB);
    expect(BODY_LIMIT_OVERRIDES.map((o) => `${o.method} ${o.path}`)).toEqual([
      "POST /v1/documents",
      "POST /v1/documents/payslips/bulk",
      "POST /v1/employees/import",
      "POST /v1/documents/:id/versions",
    ]);
  });

  it("refuses a declared Content-Length over the default with 413 problem+json", async () => {
    const body = jsonBody(DEFAULT_BODY_LIMIT_BYTES + 1);
    const res = await buildApp().request("/v1/leave/requests", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Content-Length": String(body.length),
      },
      body,
    });
    await expect413(res);
  });

  it("refuses a chunked body without Content-Length once it passes the limit", async () => {
    const res = await buildApp().request("/v1/leave/requests", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: chunked(DEFAULT_BODY_LIMIT_BYTES + 64 * 1024),
      duplex: "half",
    } as RequestInit);
    await expect413(res);
  });

  it("passes a body at the default limit to the handler intact", async () => {
    const res = await buildApp().request("/v1/leave/requests", {
      method: "POST",
      body: chunked(DEFAULT_BODY_LIMIT_BYTES),
      duplex: "half",
    } as RequestInit);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ received: DEFAULT_BODY_LIMIT_BYTES });
  });

  it("lets a 5 MB document upload through its override but refuses 25 MB", async () => {
    const app = buildApp();
    const ok = await app.request("/v1/documents", {
      method: "POST",
      body: jsonBody(5 * MIB),
    });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ received: 5 * MIB });

    const tooBig = jsonBody(25 * MIB);
    await expect413(
      await app.request("/v1/documents", {
        method: "POST",
        headers: { "Content-Length": String(tooBig.length) },
        body: tooBig,
      }),
    );
  });

  it("applies the import override only to POST /v1/employees/import", async () => {
    const app = buildApp();
    const body = jsonBody(3 * MIB);
    const imported = await app.request("/v1/employees/import", {
      method: "POST",
      body,
    });
    expect(imported.status).toBe(200);
    await expect413(
      await app.request("/v1/employees/import", {
        method: "POST",
        body: jsonBody(6 * MIB),
      }),
    );
    // Same size on a route without an override.
    await expect413(
      await app.request("/v1/leave/requests", { method: "POST", body }),
    );
  });

  it("gives a new document version the same limit as the first upload", async () => {
    const app = buildApp();
    const id = "6f1c1f8e-8a3b-4d55-9a57-0d7f3c1f2a10";
    const ok = await app.request(`/v1/documents/${id}/versions`, {
      method: "POST",
      body: jsonBody(5 * MIB),
    });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ received: 5 * MIB });

    const tooBig = jsonBody(25 * MIB);
    await expect413(
      await app.request(`/v1/documents/${id}/versions`, {
        method: "POST",
        headers: { "Content-Length": String(tooBig.length) },
        body: tooBig,
      }),
    );
  });

  it("matches a template parameter against one path segment only", async () => {
    const app = buildApp();
    const body = jsonBody(2 * MIB);
    // A sibling route under the same document keeps the default.
    await expect413(
      await app.request("/v1/documents/abc/acknowledge", {
        method: "POST",
        body,
      }),
    );
    // The parameter cannot swallow extra segments.
    await expect413(
      await app.request("/v1/documents/a/b/versions", {
        method: "POST",
        body,
      }),
    );
  });

  it("does not let a sub-path borrow an override", async () => {
    const res = await buildApp().request("/v1/documents/payslips", {
      method: "POST",
      body: jsonBody(2 * MIB),
    });
    await expect413(res);
  });

  it("leaves bodiless GET requests alone", async () => {
    const res = await buildApp().request("/v1/documents");
    expect(res.status).toBe(200);
  });
});
