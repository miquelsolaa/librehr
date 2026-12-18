// POST /webhooks/:id/test: split from webhooks.ts to keep files small.
import type { Hono } from "hono";
import { createProblemDetails } from "@librehr/contracts";
import { randomUUID } from "node:crypto";
import {
  buildWebhookRequest,
  isWebhookSuccess,
  WEBHOOK_REQUEST_TIMEOUT_MS,
} from "@librehr/core";
import { IdParamSchema, parseParams } from "../lib/validate.js";
import { requireAuth } from "../middleware/auth.js";
import { can } from "../policies/can.js";
import { resolveOutboundTarget } from "../lib/outbound-url.js";
import type { WebhookRouteDeps } from "./webhooks-deps.js";

import { withUserTenant } from "../lib/with-user-tenant.js";
export function registerWebhookTestRoute(router: Hono, deps: WebhookRouteDeps) {
  const { sql, urlPolicy, send, testLimit, webhookRepo } = deps;
  // 5. POST /webhooks/:id/test - Send test ping to webhook URL
  router.post("/webhooks/:id/test", requireAuth, testLimit, async (c) => {
    const user = c.get("user");
    const { id: webhookId } = parseParams(c, IdParamSchema, {
      detail: "Webhook subscription not found",
      code: "WEBHOOK_NOT_FOUND",
    });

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
          detail: "Only admins can test outbound webhooks",
          code: "FORBIDDEN",
        }),
        403,
        { "Content-Type": "application/problem+json" },
      );
    }

    const webhook = await withUserTenant(sql, user, async (tx) => {
      return webhookRepo.getById(tx, webhookId);
    });

    if (!webhook) {
      return c.json(
        createProblemDetails({
          status: 404,
          title: "Not Found",
          detail: "Webhook subscription not found",
          code: "WEBHOOK_NOT_FOUND",
        }),
        404,
        { "Content-Type": "application/problem+json" },
      );
    }

    // Checked again at send time: the stored URL may predate this guard, and
    // its DNS answer may have changed since it was saved. The request below
    // connects only to the addresses validated here (no second lookup).
    const target = await resolveOutboundTarget(webhook.url, urlPolicy);

    // Framed and signed like a real event delivery (same headers, a fresh
    // delivery id), so a receiver can test its verification code with it.
    const { body, headers } = buildWebhookRequest({
      deliveryId: randomUUID(),
      event: "test.ping",
      organizationId: user.organizationId,
      occurredAt: new Date().toISOString(),
      data: {
        message:
          "This is a test event from LibreHR to verify outbound webhook delivery.",
        webhookId: webhook.id,
        webhookName: webhook.name,
      },
      secret: webhook.secret,
      timestamp: Math.floor(Date.now() / 1000),
    });

    const startTime = performance.now();
    let statusCode = 0;
    let durationMs: number;
    let errorMessage: string | null = null;
    let success: boolean;

    try {
      // node:http(s) never follows redirects: a 3xx could bounce the request
      // to an internal address that was never checked, so it is reported.
      const response = await send(target, {
        method: "POST",
        headers,
        body,
        timeoutMs: WEBHOOK_REQUEST_TIMEOUT_MS,
      });

      durationMs = Math.round(performance.now() - startTime);
      statusCode = response.status;
      success = isWebhookSuccess(statusCode);
      if (statusCode >= 300 && statusCode < 400) {
        errorMessage =
          "The endpoint answered with a redirect, which is not followed";
      } else if (!success) {
        errorMessage = `The endpoint answered with HTTP ${statusCode}`;
      }
    } catch {
      durationMs = Math.round(performance.now() - startTime);
      statusCode = 0;
      success = false;
      errorMessage = "The endpoint could not be reached";
    }

    // Record delivery status in database
    await withUserTenant(sql, user, async (tx) => {
      await webhookRepo.updateDeliveryStatus(tx, webhook.id, statusCode);
    });

    return c.json({
      success,
      statusCode,
      durationMs,
      ...(errorMessage ? { error: errorMessage } : { error: null }),
    });
  });
}
