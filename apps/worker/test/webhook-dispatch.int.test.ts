import { randomUUID } from "node:crypto";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  createRoleSeparatedDatabase,
  getTestDatabase,
  type RoleSeparatedDatabase,
  type TestDatabase,
} from "@librehr/testing";
import { runMigrations } from "@librehr/db/migrate";
import { sealColumn, WebhookRepository, withTenant } from "@librehr/db";
import type {
  OutboundRequest,
  OutboundSender,
} from "@librehr/db/outbound/request";
import type { OutboundTarget } from "@librehr/db/outbound/url";
import { verifyWebhookSignature, WEBHOOK_MAX_ATTEMPTS } from "@librehr/core";
import {
  dispatchWebhookDeliveries,
  type WebhookDispatchDeps,
} from "../src/queues/webhook.dispatch.js";

interface Row {
  id: string;
  status: string;
  attempts: number;
  last_status_code: number | null;
  delay_s: number;
}

// ADM-006: worker side of webhook delivery, against the real roles and RLS.
describe("webhook delivery dispatch (ADM-006)", () => {
  let base: TestDatabase;
  let db: RoleSeparatedDatabase;
  const org = randomUUID();
  const repo = new WebhookRepository();
  let hookId: string;
  let secret: string;
  const sent: { target: OutboundTarget; request: OutboundRequest }[] = [];
  let respond: () => Promise<{ status: number }>;
  const send: OutboundSender = async (target, request) => {
    sent.push({ target, request });
    return respond();
  };
  const warn = vi.fn();
  const error = vi.fn();
  // Public answer for every host unless a test says otherwise.
  let addresses = ["93.184.216.34"];
  const deps = (): WebhookDispatchDeps => ({
    sql: db.workerSql,
    send,
    urlPolicy: { allowPrivate: false, resolve: async () => addresses },
    retentionDays: 7,
    logger: { warn, error },
  });
  const asTenant = <T>(fn: Parameters<typeof withTenant<T>>[2]) =>
    withTenant(db.workerSql, { organizationId: org }, fn);

  const queue = (event = "employee.created", hook = hookId) =>
    withTenant(db.appSql, { organizationId: org }, async (tx) => {
      await tx`INSERT INTO webhook_delivery_outbox (webhook_id, event, payload)
        VALUES (${hook}, ${event}, '{"employeeId":"e-1"}'::jsonb)`;
    });

  const rows = () =>
    asTenant(
      (tx) =>
        tx<Row[]>`SELECT id, status, attempts, last_status_code,
        round(extract(epoch FROM next_attempt_at - now()))::int AS delay_s
        FROM webhook_delivery_outbox ORDER BY created_at`,
    );

  beforeAll(async () => {
    const database = await getTestDatabase();
    if (!database) throw new Error("Docker is required");
    base = database;
    db = await createRoleSeparatedDatabase(base);
    await runMigrations(db.ownerConnectionString);
    await db.adminSql`INSERT INTO organizations (id, name, slug, timezone)
      VALUES (${org}, 'Hooks', ${org}, 'Europe/Madrid')`;
    const created = await withTenant(db.appSql, { organizationId: org }, (tx) =>
      repo.create(tx, {
        name: "Receiver",
        url: "https://hooks.example.com/in?token=receiver-secret",
        secret: "whsec_integration",
        events: ["employee.created"],
      }),
    );
    hookId = created.id;
    secret = created.secret;
  });

  afterAll(async () => {
    if (db) await db.close();
    if (base) await base.close();
  });

  beforeEach(async () => {
    sent.length = 0;
    warn.mockReset();
    error.mockReset();
    addresses = ["93.184.216.34"];
    respond = async () => ({ status: 204 });
    await db.adminSql`DELETE FROM webhook_delivery_outbox`;
    await db.adminSql`UPDATE webhooks SET enabled = true,
      events = '["employee.created"]'::jsonb, last_delivery_status = NULL`;
  });

  it("sends a signed request with a delivery id and records success", async () => {
    await queue();
    await dispatchWebhookDeliveries(deps());
    expect(sent).toHaveLength(1);
    const { target, request } = sent[0]!;
    const [row] = await rows();
    expect(target.hostname).toBe("hooks.example.com");
    expect(target.addresses).toEqual(["93.184.216.34"]);
    expect(request.headers["X-LibreHR-Event"]).toBe("employee.created");
    expect(request.headers["X-LibreHR-Delivery"]).toBe(row?.id);
    expect(request.timeoutMs).toBe(5000);
    const body = request.body ?? "";
    const signature = request.headers["X-LibreHR-Signature-256"] ?? "";
    expect(verifyWebhookSignature(body, signature, secret)).toBe(true);
    expect(signature).toMatch(
      new RegExp(
        `^t=${request.headers["X-LibreHR-Timestamp"]},v1=[0-9a-f]{64}$`,
      ),
    );
    expect(JSON.parse(body)).toMatchObject({
      id: row?.id,
      event: "employee.created",
      organizationId: org,
      data: { employeeId: "e-1" },
    });
    expect(row).toMatchObject({ status: "delivered", attempts: 1 });
    const [hook] = await asTenant(
      (tx) =>
        tx<{ last_delivery_status: number; last_delivered_at: Date }[]>`
          SELECT last_delivery_status, last_delivered_at FROM webhooks`,
    );
    expect(hook?.last_delivery_status).toBe(204);
    expect(hook?.last_delivered_at).toBeInstanceOf(Date);
  });

  it("holds no lock or transaction on the row while the request is in flight", async () => {
    await queue();
    respond = async () => {
      // Another session can lock the row and sees the committed claim.
      const seen = await db.adminSql.begin(
        (tx) => tx<{ attempts: number }[]>`
          SELECT attempts FROM webhook_delivery_outbox FOR UPDATE NOWAIT`,
      );
      expect(seen[0]?.attempts).toBe(1);
      return { status: 200 };
    };
    await dispatchWebhookDeliveries(deps());
    expect(sent).toHaveLength(1);
    expect(error).not.toHaveBeenCalled();
  });

  it("retries a failed delivery with exponential backoff", async () => {
    await queue();
    respond = async () => ({ status: 503 });
    await dispatchWebhookDeliveries(deps());
    let [row] = await rows();
    expect(row).toMatchObject({
      status: "pending",
      attempts: 1,
      last_status_code: 503,
    });
    expect(row?.delay_s).toBeGreaterThanOrEqual(58);
    expect(row?.delay_s).toBeLessThanOrEqual(60);
    // Not due yet: a second sweep sends nothing.
    await dispatchWebhookDeliveries(deps());
    expect(sent).toHaveLength(1);
    await asTenant(
      (tx) => tx`UPDATE webhook_delivery_outbox SET next_attempt_at = now()`,
    );
    await dispatchWebhookDeliveries(deps());
    [row] = await rows();
    expect(row?.attempts).toBe(2);
    expect(row?.delay_s).toBeGreaterThanOrEqual(118);
    expect(row?.delay_s).toBeLessThanOrEqual(120);
    expect(sent.map((s) => s.request.headers["X-LibreHR-Delivery"])).toEqual([
      row?.id,
      row?.id,
    ]);
    const log = JSON.stringify(warn.mock.calls);
    expect(log).toContain("will retry");
    expect(log).not.toContain("receiver-secret");
    expect(log).not.toContain("e-1");
  });

  it("marks a delivery failed after the last attempt", async () => {
    await queue();
    await asTenant(
      (tx) =>
        tx`UPDATE webhook_delivery_outbox SET attempts = ${WEBHOOK_MAX_ATTEMPTS - 1}`,
    );
    respond = async () => {
      throw new Error("connect ECONNREFUSED");
    };
    await dispatchWebhookDeliveries(deps());
    const [row] = await rows();
    expect(row).toMatchObject({
      status: "failed",
      attempts: WEBHOOK_MAX_ATTEMPTS,
      last_status_code: 0,
    });
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({
        msg: "webhook delivery failed permanently",
        reason: "unreachable",
        attempt: WEBHOOK_MAX_ATTEMPTS,
      }),
    );
    await dispatchWebhookDeliveries(deps());
    expect(sent).toHaveLength(1);
  });

  it("never connects to a target that resolves to a private address", async () => {
    addresses = ["169.254.169.254"];
    await queue();
    await dispatchWebhookDeliveries(deps());
    expect(sent).toHaveLength(0);
    const [row] = await rows();
    expect(row).toMatchObject({
      status: "pending",
      attempts: 1,
      last_status_code: 0,
    });
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ reason: "target_not_allowed" }),
    );
  });

  it("cancels deliveries for a disabled or unsubscribed webhook", async () => {
    await queue();
    await withTenant(db.appSql, { organizationId: org }, (tx) =>
      repo.update(tx, hookId, { enabled: false }),
    );
    await dispatchWebhookDeliveries(deps());
    await withTenant(db.appSql, { organizationId: org }, (tx) =>
      repo.update(tx, hookId, { enabled: true, events: ["leave.approved"] }),
    );
    await queue();
    await dispatchWebhookDeliveries(deps());
    expect(sent).toHaveLength(0);
    expect((await rows()).map((r) => r.status)).toEqual([
      "cancelled",
      "cancelled",
    ]);
  });

  it("sends a delivery once when two sweeps run at the same time", async () => {
    await queue();
    respond = async () => {
      await new Promise((resolve) => setTimeout(resolve, 200));
      return { status: 200 };
    };
    await Promise.all([
      dispatchWebhookDeliveries(deps()),
      dispatchWebhookDeliveries(deps()),
    ]);
    expect(sent).toHaveLength(1);
  });

  it("fails without sending when the signing secret cannot be opened", async () => {
    const broken = randomUUID();
    const sealedForAnotherRow = sealColumn("whsec_x", {
      table: "webhooks",
      column: "secret",
      organizationId: org,
      rowId: randomUUID(),
    });
    await db.adminSql`INSERT INTO webhooks (id, organization_id, name, url, secret, events)
      VALUES (${broken}, ${org}, 'Broken', 'https://hooks.example.com', ${sealedForAnotherRow},
        '["employee.created"]'::jsonb)`;
    await queue("employee.created", broken);
    await dispatchWebhookDeliveries(deps());
    expect(sent).toHaveLength(0);
    const [row] = await rows();
    expect(row).toMatchObject({
      status: "pending",
      attempts: 1,
      last_status_code: 0,
    });
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ reason: "secret_unreadable" }),
    );
    await db.adminSql`DELETE FROM webhooks WHERE id = ${broken}`;
  });

  it("purges finished deliveries after the retention period", async () => {
    await queue();
    await queue();
    await asTenant(async (tx) => {
      const [old] = await tx<
        { id: string }[]
      >`SELECT id FROM webhook_delivery_outbox LIMIT 1`;
      await tx`UPDATE webhook_delivery_outbox SET status = 'delivered',
        completed_at = now() - interval '8 days' WHERE id = ${old!.id}`;
    });
    await dispatchWebhookDeliveries(deps());
    const remaining = await rows();
    expect(remaining).toHaveLength(1);
    expect(remaining[0]?.status).toBe("delivered");
  });
});
