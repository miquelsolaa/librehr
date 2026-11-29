import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  getTestDatabase,
  seedScopedOrg,
  type FixturePerson,
  type ScopedOrgFixture,
  type TestDatabase,
} from "@librehr/testing";
import { runMigrations } from "@librehr/db/migrate";
import type { ProblemDetails, WebhookItem } from "@librehr/contracts";
import { createApp } from "../src/app.js";
import type { OutboundSender } from "../src/lib/outbound-request.js";
import { as, fixtureAuthPort } from "./support/fixture-app.js";
import { isolatedRateLimitStore } from "./support/rate-limit.js";

const max = 2;
const tight = { windowMs: 60_000, max };
const roomy = { windowMs: 60_000, max: 10 };

type Limits = {
  reportExportRateLimit?: { windowMs: number; max: number };
  dsrExportRateLimit?: { windowMs: number; max: number };
  webhookTestRateLimit?: { windowMs: number; max: number };
};

// Report exports (RPT-001, RPT-002), the data-subject export (ADM-004) and
// the webhook test (ADM-006) are capped per user: each reads a whole data
// set or makes an outbound request.
describe("export and webhook test rate limits", () => {
  let db: TestDatabase;
  let a: ScopedOrgFixture;
  let b: ScopedOrgFixture;
  let webhookId = "";

  // No real DNS or network: a fixed answer and a fake sender.
  const resolveHost = async (hostname: string) => {
    if (hostname !== "hooks.example.com") throw new Error("ENOTFOUND");
    return ["93.184.216.35"];
  };
  const sendWebhook = vi.fn<OutboundSender>();

  /** An app with its own counters and the given limits. */
  const appWith = async (limits: Limits) => {
    const sql = await db.appSql();
    return createApp({
      sql,
      authPort: fixtureAuthPort([a.admin, a.manager, a.report, b.admin]),
      rateLimitStore: isolatedRateLimitStore(sql),
      trustProxy: 1,
      config: { nodeEnv: "test", resolveHost, sendWebhook },
      ...limits,
    });
  };
  type App = Awaited<ReturnType<typeof appWith>>;

  let ipCounter = 0;
  const send = (
    app: App,
    method: "GET" | "POST",
    path: string,
    who: FixturePerson | null,
    body?: unknown,
  ) =>
    app.request(path, {
      method,
      headers: {
        ...(who ? as(who, true) : { "Content-Type": "application/json" }),
        // A new address per request: the per-user budget must still hold.
        "X-Forwarded-For": `198.51.100.${(ipCounter++ % 250) + 1}`,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

  const expect429 = async (res: Response) => {
    expect(res.status).toBe(429);
    expect(res.headers.get("content-type")).toContain(
      "application/problem+json",
    );
    expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(((await res.json()) as ProblemDetails).code).toBe(
      "RATE_LIMIT_EXCEEDED",
    );
  };

  beforeAll(async () => {
    const database = await getTestDatabase();
    if (!database) throw new Error("Docker is required for this suite");
    db = database;
    await runMigrations(db.connectionString);
    a = await seedScopedOrg(db.sql, "erl-a");
    b = await seedScopedOrg(db.sql, "erl-b");

    const app = await appWith({});
    const created = await send(app, "POST", "/v1/webhooks", a.admin, {
      name: "Rate limit hook",
      url: "https://hooks.example.com/librehr",
      events: ["employee.created"],
      enabled: true,
    });
    expect(created.status).toBe(201);
    webhookId = ((await created.json()) as WebhookItem).id;
  }, 60000);
  afterEach(() => {
    sendWebhook.mockReset();
  });
  afterAll(async () => {
    if (db) await db.close();
  });

  describe("report exports", () => {
    const headcount =
      "/v1/reports/headcount/export?startDate=2026-01-01&endDate=2026-12-31";

    it("caps exports per user across both exports, before the query is validated", async () => {
      const app = await appWith({ reportExportRateLimit: tight });
      // The fixture's employment data may make the report answer 409
      // (REPORT_DATA_INCOMPLETE); only whether the limit refused matters here.
      for (let i = 0; i < max; i++) {
        expect([200, 409]).toContain(
          (await send(app, "GET", headcount, a.admin)).status,
        );
      }
      await expect429(await send(app, "GET", headcount, a.admin));
      // The gestoría export draws on the same budget.
      await expect429(
        await send(app, "GET", "/v1/reports/gestoria/export", a.admin),
      );
      // An invalid query is refused by the limit too: it runs first.
      await expect429(
        await send(app, "GET", "/v1/reports/headcount/export", a.admin),
      );
      // The on-screen report is not limited.
      expect(
        (
          await send(
            app,
            "GET",
            "/v1/reports/headcount?startDate=2026-01-01&endDate=2026-12-31",
            a.admin,
          )
        ).status,
      ).not.toBe(429);
      // Another organization's admin keeps their budget.
      expect([200, 409]).toContain(
        (await send(app, "GET", headcount, b.admin)).status,
      );
    });

    it("still answers 401, 403 and 400 below the limit", async () => {
      const app = await appWith({ reportExportRateLimit: roomy });
      expect((await send(app, "GET", headcount, null)).status).toBe(401);
      expect((await send(app, "GET", headcount, a.report)).status).toBe(403);
      expect(
        (await send(app, "GET", "/v1/reports/gestoria/export", a.manager))
          .status,
      ).toBe(403);
      expect(
        (await send(app, "GET", "/v1/reports/headcount/export", a.admin))
          .status,
      ).toBe(400);
    });
  });

  describe("GET /v1/employees/:id/dsr-export", () => {
    const path = (id: string) => `/v1/employees/${id}/dsr-export`;

    it("caps exports per user, before the id is validated", async () => {
      const app = await appWith({ dsrExportRateLimit: tight });
      for (let i = 0; i < max; i++) {
        expect(
          (await send(app, "GET", path(a.report.employeeId), a.report)).status,
        ).toBe(200);
      }
      await expect429(
        await send(app, "GET", path(a.report.employeeId), a.report),
      );
      await expect429(await send(app, "GET", path("not-a-uuid"), a.report));
      // The admin of the same organization keeps their own budget.
      expect(
        (await send(app, "GET", path(a.report.employeeId), a.admin)).status,
      ).toBe(200);
    });

    it("still answers 401, 403 and cross-tenant 404 below the limit", async () => {
      const app = await appWith({ dsrExportRateLimit: roomy });
      expect(
        (await send(app, "GET", path(a.report.employeeId), null)).status,
      ).toBe(401);
      expect(
        (await send(app, "GET", path(a.report.employeeId), a.manager)).status,
      ).toBe(403);
      expect(
        (await send(app, "GET", path(a.report.employeeId), b.admin)).status,
      ).toBe(404);
    });
  });

  describe("POST /v1/webhooks/:id/test", () => {
    const path = () => `/v1/webhooks/${webhookId}/test`;

    it("caps tests per user and makes no outbound call once limited", async () => {
      sendWebhook.mockResolvedValue({ status: 200 });
      const app = await appWith({ webhookTestRateLimit: tight });
      for (let i = 0; i < max; i++) {
        expect((await send(app, "POST", path(), a.admin)).status).toBe(200);
      }
      expect(sendWebhook).toHaveBeenCalledTimes(max);
      await expect429(await send(app, "POST", path(), a.admin));
      expect(sendWebhook).toHaveBeenCalledTimes(max);
      // Another organization's admin keeps their budget (and cannot see
      // this organization's webhook).
      expect((await send(app, "POST", path(), b.admin)).status).toBe(404);
      expect(sendWebhook).toHaveBeenCalledTimes(max);
    });

    it("still answers 401 and 403 below the limit", async () => {
      const app = await appWith({ webhookTestRateLimit: roomy });
      expect((await send(app, "POST", path(), null)).status).toBe(401);
      expect((await send(app, "POST", path(), a.report)).status).toBe(403);
      expect(sendWebhook).not.toHaveBeenCalled();
    });
  });
});
