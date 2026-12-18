import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  createRoleSeparatedDatabase,
  getTestDatabase,
  type RoleSeparatedDatabase,
  type TestDatabase,
} from "@librehr/testing";
import { runMigrations } from "@librehr/db/migrate";
import { WebhookRepository, withTenant } from "@librehr/db";
import type {
  OutboundRequest,
  OutboundSender,
} from "@librehr/db/outbound/request";
import {
  dispatchWebhookDeliveries,
  type WebhookDispatchDeps,
} from "../src/queues/webhook.dispatch.js";
import { roundRobin } from "../src/lib/webhook-select.js";

// ADM-006: one busy organization or one dead endpoint must not hold back the
// deliveries of the others.
describe("webhook delivery fairness (ADM-006)", () => {
  let base: TestDatabase;
  let db: RoleSeparatedDatabase;
  const busyOrg = randomUUID();
  const quietOrg = randomUUID();
  const hooks = { busy: "", quiet: "" };
  const sent: string[] = [];
  const send: OutboundSender = async (_target, request: OutboundRequest) => {
    sent.push(JSON.parse(request.body ?? "{}").organizationId as string);
    return { status: 204 };
  };
  const deps = (
    limits: WebhookDispatchDeps["limits"] = {},
  ): WebhookDispatchDeps => ({
    sql: db.workerSql,
    send,
    urlPolicy: { allowPrivate: false, resolve: async () => ["93.184.216.34"] },
    retentionDays: 7,
    logger: { warn: () => {}, error: () => {} },
    limits: { parallel: 1, ...limits },
  });

  /** Queues `count` deliveries, `ageMinutes` old (older ones list first). */
  const queue = (org: string, hook: string, count: number, ageMinutes = 0) =>
    withTenant(db.appSql, { organizationId: org }, async (tx) => {
      for (let i = 0; i < count; i++) {
        await tx`INSERT INTO webhook_delivery_outbox
            (webhook_id, event, payload, created_at, next_attempt_at)
          VALUES (${hook}, 'employee.created', '{"employeeId":"e"}'::jsonb,
            now() - make_interval(mins => ${ageMinutes + i}),
            now() - make_interval(mins => ${ageMinutes + i}))`;
      }
    });

  beforeAll(async () => {
    const database = await getTestDatabase();
    if (!database) throw new Error("Docker is required");
    base = database;
    db = await createRoleSeparatedDatabase(base);
    await runMigrations(db.ownerConnectionString);
    const repo = new WebhookRepository();
    for (const [org, key] of [
      [busyOrg, "busy"],
      [quietOrg, "quiet"],
    ] as const) {
      await db.adminSql`INSERT INTO organizations (id, name, slug, timezone)
        VALUES (${org}, ${key}, ${org}, 'Europe/Madrid')`;
      const created = await withTenant(
        db.appSql,
        { organizationId: org },
        (tx) =>
          repo.create(tx, {
            name: key,
            url: `https://${key}.example.com/in`,
            secret: `whsec_${key}`,
            events: ["employee.created"],
          }),
      );
      hooks[key] = created.id;
    }
  });

  afterAll(async () => {
    if (db) await db.close();
    if (base) await base.close();
  });

  beforeEach(async () => {
    sent.length = 0;
    await db.adminSql`DELETE FROM webhook_delivery_outbox`;
  });

  it("takes organizations in turns instead of oldest first", async () => {
    await queue(busyOrg, hooks.busy, 6, 60);
    await queue(quietOrg, hooks.quiet, 2);
    await dispatchWebhookDeliveries(deps());
    expect(sent).toHaveLength(8);
    // The quiet organization's newer rows go out among the first ones.
    expect(sent.slice(0, 4).filter((o) => o === quietOrg)).toHaveLength(2);
  });

  it("asks every organization when the oldest-first listing is full", async () => {
    // The listing (3 rows) shows only the busy organization's backlog.
    await queue(busyOrg, hooks.busy, 5, 60);
    await queue(quietOrg, hooks.quiet, 1);
    await dispatchWebhookDeliveries(deps({ probe: 3, perWebhookPerSweep: 2 }));
    expect(sent.filter((o) => o === quietOrg)).toHaveLength(1);
    expect(sent.filter((o) => o === busyOrg)).toHaveLength(2);
  });

  it("interleaves lists in turns", () => {
    expect(roundRobin([[1, 2, 3], [4], [5, 6]])).toEqual([1, 4, 5, 2, 6, 3]);
    expect(roundRobin([])).toEqual([]);
  });
});
