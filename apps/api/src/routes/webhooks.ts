import { Hono } from "hono";
import type { Sql } from "postgres";
import {
  type AuthUser,
  CreateWebhookRequestSchema,
  createProblemDetails,
} from "@librehr/contracts";
import { withTenant, WebhookRepository, AuditRepository } from "@librehr/db";
import { generateWebhookSecret } from "@librehr/core";
import { parseJsonBody } from "../lib/validate.js";
import { requireAuth } from "../middleware/auth.js";
import { createUserRateLimiter } from "../middleware/rate-limit.js";
import type { RateLimitStore } from "../lib/rate-limit-store.js";
import { can } from "../policies/can.js";
import {
  assertPublicHttpsUrl,
  type OutboundUrlPolicy,
} from "../lib/outbound-url.js";
import {
  sendPinnedRequest,
  type OutboundSender,
} from "../lib/outbound-request.js";
import { toWebhookResponse, type WebhookRouteDeps } from "./webhooks-deps.js";
import { registerWebhookUpdateDeleteRoutes } from "./webhooks-update-delete-routes.js";
import { registerWebhookTestRoute } from "./webhooks-test-route.js";

/** Default webhook test rate limit per user: 10 per minute. */
export const DEFAULT_WEBHOOK_TEST_RATE_LIMIT = { windowMs: 60_000, max: 10 };

export interface WebhookRouteOptions {
  /** Shared store of the rate limit. */
  rateLimitStore: RateLimitStore;
  /** TRUST_PROXY: reverse-proxy hops whose X-Forwarded-For entries are trusted. */
  trustProxy?: number | undefined;
  /** Overrides DEFAULT_WEBHOOK_TEST_RATE_LIMIT (tests). */
  testRateLimit?: { windowMs: number; max: number } | undefined;
}

export function createWebhookRoutes(
  sql: Sql,
  urlPolicy: OutboundUrlPolicy,
  options: WebhookRouteOptions,
  send: OutboundSender = sendPinnedRequest,
) {
  const router = new Hono();
  // Each test makes an outbound request (DNS lookup and connection) to an
  // admin-chosen URL: capped per user so it cannot be used as a request loop.
  const testLimit = createUserRateLimiter(
    "webhooks.test.user",
    options.rateLimitStore,
    options.testRateLimit ?? DEFAULT_WEBHOOK_TEST_RATE_LIMIT,
    options.trustProxy,
  );
  const webhookRepo = new WebhookRepository();
  const auditRepo = new AuditRepository();
  const deps: WebhookRouteDeps = {
    sql,
    urlPolicy,
    send,
    testLimit,
    webhookRepo,
    auditRepo,
  };

  // 1. GET /webhooks - List webhooks (admin/org.write)
  router.get("/webhooks", requireAuth, async (c) => {
    const user = (c.get as (key: string) => unknown)("user") as AuthUser;

    if (
      !can(
        {
          userId: user.id,
          role: user.role,
          organizationId: user.organizationId,
        },
        "org.write",
      )
    ) {
      return c.json(
        createProblemDetails({
          status: 403,
          title: "Forbidden",
          detail: "Insufficient permissions to view webhooks",
          code: "FORBIDDEN",
        }),
        403,
        { "Content-Type": "application/problem+json" },
      );
    }

    const items = await withTenant(
      sql,
      { organizationId: user.organizationId, userId: user.id },
      async (tx) => {
        return webhookRepo.list(tx);
      },
    );

    return c.json(items.map((item) => toWebhookResponse(item)));
  });

  // 2. POST /webhooks - Create webhook (org.write)
  router.post("/webhooks", requireAuth, async (c) => {
    const user = (c.get as (key: string) => unknown)("user") as AuthUser;

    if (
      !can(
        {
          userId: user.id,
          role: user.role,
          organizationId: user.organizationId,
        },
        "org.write",
      )
    ) {
      return c.json(
        createProblemDetails({
          status: 403,
          title: "Forbidden",
          detail: "Only admins can configure outbound webhooks",
          code: "FORBIDDEN",
        }),
        403,
        { "Content-Type": "application/problem+json" },
      );
    }

    const input = await parseJsonBody(c, CreateWebhookRequestSchema);

    await assertPublicHttpsUrl(input.url, urlPolicy);
    const secret = generateWebhookSecret();

    const created = await withTenant(
      sql,
      { organizationId: user.organizationId, userId: user.id },
      async (tx) => {
        const item = await webhookRepo.create(tx, {
          name: input.name,
          url: input.url,
          secret,
          events: input.events,
          ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
        });

        await auditRepo.log(tx, {
          action: "webhook.created",
          actorId: user.id,
          resourceType: "webhook",
          resourceId: item.id,
          metadata: { name: item.name, url: item.url, events: item.events },
        });

        return item;
      },
    );

    return c.json(toWebhookResponse(created, created.secret), 201);
  });

  registerWebhookUpdateDeleteRoutes(router, deps);
  registerWebhookTestRoute(router, deps);

  return router;
}
