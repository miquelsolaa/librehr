import { Hono } from "hono";
import type { Sql } from "postgres";
import { describe, expect, it } from "vitest";
import type { AuthUser, ProblemDetails } from "@librehr/contracts";
import type { FixturePerson } from "@librehr/testing";
import { createGlobalRateLimiter } from "../src/middleware/global-rate-limit.js";
import { createApp } from "../src/app.js";
import { fixtureAuthPort } from "./support/fixture-app.js";
import { memoryRateLimitStore } from "./support/rate-limit.js";

// Architecture 3.2 rate-limit step, PRD §8 Security (OWASP ASVS L2):
// the in-process API-wide ceiling (sec-edge decision D8).

interface Clock {
  now: () => number;
  advance: (ms: number) => void;
}

function fakeClock(start = 1_000_000): Clock {
  let t = start;
  return { now: () => t, advance: (ms) => (t += ms) };
}

interface BuildOptions {
  userPerMinute?: number;
  ipPerMinute?: number;
  trustProxy?: number;
  maxKeys?: number;
  clock?: Clock;
}

/**
 * The limiter around a stand-in auth step: `X-Test-User` signs a user in,
 * and a Bearer token costs one counted lookup (`Bearer valid-<id>` resolves).
 */
function buildApp(options: BuildOptions = {}) {
  const app = new Hono();
  const lookups = { count: 0 };
  const limiter = createGlobalRateLimiter({
    userPerMinute: options.userPerMinute ?? 3,
    ipPerMinute: options.ipPerMinute ?? 2,
    trustProxy: options.trustProxy,
    maxKeys: options.maxKeys,
    now: (options.clock ?? fakeClock()).now,
  });
  app.use("*", limiter.beforeAuth);
  app.use("*", async (c, next) => {
    let id = c.req.header("x-test-user");
    const bearer = c.req.header("authorization")?.replace(/^Bearer /, "");
    if (bearer !== undefined) {
      lookups.count += 1;
      if (bearer.startsWith("valid-")) id = bearer.slice("valid-".length);
    }
    if (id) {
      const user: AuthUser = {
        id,
        email: `${id}@example.test`,
        name: id,
        role: "employee",
        organizationId: "org-1",
      };
      c.set("user" as never, user as never);
    }
    await next();
  });
  app.use("*", limiter.afterAuth);
  app.get("/healthz", (c) => c.json({ status: "ok" }));
  app.get("/readyz", (c) => c.json({ status: "ready" }));
  app.get("/v1/ping", (c) => c.json({ ok: true }));
  return Object.assign(app, { lookups });
}

function send(
  app: Hono,
  init: {
    user?: string;
    bearer?: string;
    ip?: string;
    forwardedFor?: string;
    path?: string;
  },
) {
  const headers: Record<string, string> = {};
  if (init.user) headers["X-Test-User"] = init.user;
  if (init.bearer) headers["Authorization"] = `Bearer ${init.bearer}`;
  if (init.forwardedFor) headers["X-Forwarded-For"] = init.forwardedFor;
  const env = {
    incoming: { socket: { remoteAddress: init.ip ?? "10.0.0.1" } },
  };
  return app.request(init.path ?? "/v1/ping", { headers }, env);
}

async function statuses(
  count: number,
  request: () => Response | Promise<Response>,
): Promise<number[]> {
  const out: number[] = [];
  for (let i = 0; i < count; i += 1) out.push((await request()).status);
  return out;
}

describe("global rate limit", () => {
  it("limits a user after N requests per minute and resets with the window", async () => {
    const clock = fakeClock();
    const app = buildApp({ clock });
    const alice = () => send(app, { user: "alice" });

    expect(await statuses(3, alice)).toEqual([200, 200, 200]);
    const refused = await alice();
    expect(refused.status).toBe(429);
    expect(refused.headers.get("content-type")).toContain(
      "application/problem+json",
    );
    expect(refused.headers.get("retry-after")).toBe("60");
    const body = (await refused.json()) as ProblemDetails;
    expect(body.code).toBe("RATE_LIMIT_EXCEEDED");

    clock.advance(30_000);
    const later = await alice();
    expect(later.status).toBe(429);
    expect(later.headers.get("retry-after")).toBe("30");

    clock.advance(30_000);
    expect((await alice()).status).toBe(200);
  });

  it("counts two users behind one address separately", async () => {
    const app = buildApp();
    const ip = "203.0.113.7";
    expect(await statuses(3, () => send(app, { user: "alice", ip }))).toEqual([
      200, 200, 200,
    ]);
    expect((await send(app, { user: "alice", ip })).status).toBe(429);
    // Bob shares the office address but has his own budget, and signed-in
    // traffic does not use up the address's anonymous budget either.
    expect(await statuses(3, () => send(app, { user: "bob", ip }))).toEqual([
      200, 200, 200,
    ]);
    expect(await statuses(2, () => send(app, { ip }))).toEqual([200, 200]);
  });

  it("counts a user from any address", async () => {
    const app = buildApp();
    const ips = [
      "198.51.100.1",
      "198.51.100.2",
      "198.51.100.3",
      "198.51.100.4",
    ];
    const results: number[] = [];
    for (const ip of ips) {
      results.push((await send(app, { user: "alice", ip })).status);
    }
    expect(results).toEqual([200, 200, 200, 429]);
  });

  it("limits anonymous requests per address at their own threshold", async () => {
    const app = buildApp({ userPerMinute: 100, ipPerMinute: 2 });
    const a = () => send(app, { ip: "203.0.113.7" });
    expect(await statuses(3, a)).toEqual([200, 200, 429]);
    expect((await send(app, { ip: "203.0.113.8" })).status).toBe(200);
    // IPv6 clients are counted per /64.
    const v6 = (host: string) => () =>
      send(app, { ip: `2001:db8:1:2::${host}` });
    expect((await v6("1")()).status).toBe(200);
    expect((await v6("2")()).status).toBe(200);
    expect((await v6("3")()).status).toBe(429);
  });

  it("refuses junk credentials before the lookup once over the address limit", async () => {
    const clock = fakeClock();
    const app = buildApp({ ipPerMinute: 3, clock });
    const ip = "203.0.113.9";
    const junk = () => send(app, { ip, bearer: "lhr_unknown" });
    // N + 1 requests with an unknown token make at most N lookups.
    expect(await statuses(4, junk)).toEqual([200, 200, 200, 429]);
    expect(app.lookups.count).toBe(3);
    expect(await statuses(5, junk)).toEqual(Array<number>(5).fill(429));
    expect(app.lookups.count).toBe(3);
    // Another address still gets its own lookups.
    expect((await send(app, { ip: "203.0.113.10", bearer: "x" })).status).toBe(
      200,
    );
    clock.advance(60_000);
    expect((await junk()).status).toBe(200);
  });

  it("does not let valid credentials or anonymous traffic trip the pre-auth stage", async () => {
    const app = buildApp({ userPerMinute: 100, ipPerMinute: 2 });
    const ip = "203.0.113.11";
    // Valid sessions never add to the address's failed-lookup count.
    expect(
      await statuses(5, () => send(app, { ip, bearer: "valid-alice" })),
    ).toEqual(Array<number>(5).fill(200));
    // Anonymous requests without credentials use up the anonymous budget...
    expect(await statuses(3, () => send(app, { ip }))).toEqual([200, 200, 429]);
    // ...but a colleague with a valid session behind the same NAT still passes.
    expect((await send(app, { ip, bearer: "valid-bob" })).status).toBe(200);
    // Two junk lookups still happen before the pre-auth stage refuses.
    const before = app.lookups.count;
    await statuses(3, () => send(app, { ip, bearer: "junk" }));
    expect(app.lookups.count - before).toBe(2);
  });

  it("counts server-rendered calls against the visitor the web server forwards", async () => {
    // Findings 14/28/32: the web server renders the directory with the
    // visitor's cookie from its own address. It forwards the visitor's
    // address as one trusted hop, so junk cookies from one visitor exhaust
    // only that visitor's budget, not every visitor's.
    const app = buildApp({ ipPerMinute: 2, trustProxy: 1 });
    const web = "172.18.0.4";
    const attacker = () =>
      send(app, { ip: web, forwardedFor: "198.51.100.66", bearer: "junk" });
    expect(await statuses(3, attacker)).toEqual([200, 200, 429]);
    const visitor = (bearer: string) =>
      send(app, { ip: web, forwardedFor: "203.0.113.20", bearer });
    expect((await visitor("valid-alice")).status).toBe(200);
    expect((await visitor("junk-but-first")).status).toBe(200);
  });

  it("never limits the health endpoints", async () => {
    const app = buildApp({ ipPerMinute: 1, userPerMinute: 1 });
    expect((await send(app, {})).status).toBe(200);
    expect((await send(app, {})).status).toBe(429);
    for (const path of ["/healthz", "/readyz"]) {
      expect(await statuses(5, () => send(app, { path }))).toEqual([
        200, 200, 200, 200, 200,
      ]);
    }
  });

  it("turns each ceiling off with 0", async () => {
    const app = buildApp({ userPerMinute: 0, ipPerMinute: 0 });
    expect(await statuses(20, () => send(app, { user: "alice" }))).toEqual(
      Array<number>(20).fill(200),
    );
    expect(await statuses(20, () => send(app, {}))).toEqual(
      Array<number>(20).fill(200),
    );

    // Off for users only: anonymous requests are still limited.
    const usersOff = buildApp({ userPerMinute: 0, ipPerMinute: 1 });
    expect(await statuses(5, () => send(usersOff, { user: "a" }))).toEqual(
      Array<number>(5).fill(200),
    );
    expect(await statuses(2, () => send(usersOff, {}))).toEqual([200, 429]);
  });

  it("keeps at most maxKeys counters, evicting the oldest window", async () => {
    const clock = fakeClock();
    const app = buildApp({ userPerMinute: 1, maxKeys: 2, clock });
    expect((await send(app, { user: "a" })).status).toBe(200);
    expect((await send(app, { user: "a" })).status).toBe(429);
    clock.advance(1);
    expect((await send(app, { user: "b" })).status).toBe(200);
    expect((await send(app, { user: "b" })).status).toBe(429);
    // A third key evicts "a" (the oldest window); "b" is still counted.
    expect((await send(app, { user: "c" })).status).toBe(200);
    expect((await send(app, { user: "b" })).status).toBe(429);
    // "a" was forgotten, so it starts a fresh window (and evicts "b").
    expect((await send(app, { user: "a" })).status).toBe(200);
    expect((await send(app, { user: "b" })).status).toBe(200);
  });

  it("uses the X-Forwarded-For hop only behind a trusted proxy", async () => {
    const proxy = "172.18.0.5";
    const behindCaddy = buildApp({ ipPerMinute: 1, trustProxy: 1 });
    // Two real clients behind one proxy are counted apart.
    expect(
      (await send(behindCaddy, { ip: proxy, forwardedFor: "203.0.113.7" }))
        .status,
    ).toBe(200);
    expect(
      (await send(behindCaddy, { ip: proxy, forwardedFor: "203.0.113.8" }))
        .status,
    ).toBe(200);
    // A spoofed left-most entry does not give the client a fresh budget.
    expect(
      (
        await send(behindCaddy, {
          ip: proxy,
          forwardedFor: "6.6.6.6, 203.0.113.7",
        })
      ).status,
    ).toBe(429);

    // With no trusted proxy the header is ignored: the socket address counts.
    const direct = buildApp({ ipPerMinute: 1, trustProxy: 0 });
    expect(
      (await send(direct, { ip: proxy, forwardedFor: "203.0.113.7" })).status,
    ).toBe(200);
    expect(
      (await send(direct, { ip: proxy, forwardedFor: "203.0.113.8" })).status,
    ).toBe(429);
  });
});

describe("createApp global rate limit wiring", () => {
  const alice: FixturePerson = {
    id: "00000000-0000-4000-8000-00000000a11c",
    email: "alice@example.test",
    name: "Alice",
    role: "employee",
    organizationId: "00000000-0000-4000-8000-0000000000a1",
    employeeId: "00000000-0000-4000-8000-0000000000e1",
  };

  function app(globalRateLimit?: {
    userPerMinute: number;
    ipPerMinute: number;
  }) {
    return createApp({
      // Only the organization 2FA policy lookup (AUTH-003) queries it; no rows
      // reads as "not required". The limiter answers before any route does.
      sql: (async () => []) as unknown as Sql,
      authPort: fixtureAuthPort([alice]),
      rateLimitStore: memoryRateLimitStore(),
      nodeEnv: "test",
      globalRateLimit,
    });
  }

  it("counts signed-in users and anonymous clients after auth", async () => {
    const limited = app({ userPerMinute: 1, ipPerMinute: 1 });
    const anon = () => limited.request("/v1/unknown-route");
    expect((await anon()).status).toBe(404);
    expect((await anon()).status).toBe(429);

    const signedIn = () =>
      limited.request("/v1/unknown-route", {
        headers: { Authorization: `Bearer ${alice.id}` },
      });
    expect((await signedIn()).status).toBe(404);
    expect((await signedIn()).status).toBe(429);

    expect((await limited.request("/healthz")).status).toBe(200);
  });

  it("mounts no ceiling when none is configured", async () => {
    const open = app();
    expect(await statuses(5, () => open.request("/v1/unknown-route"))).toEqual(
      Array<number>(5).fill(404),
    );
  });
});
