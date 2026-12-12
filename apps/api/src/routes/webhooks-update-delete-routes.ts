// PATCH and DELETE /webhooks/:id: split from webhooks.ts to keep files small.
import type { Hono } from "hono";
import {
  type AuthUser,
  UpdateWebhookRequestSchema,
  createProblemDetails,
} from "@librehr/contracts";
import { withTenant } from "@librehr/db";
import { generateWebhookSecret } from "@librehr/core";
import { IdParamSchema, parseJsonBody, parseParams } from "../lib/validate.js";
import { requireAuth } from "../middleware/auth.js";
import { can } from "../policies/can.js";
import { assertPublicHttpsUrl } from "../lib/outbound-url.js";
import { toWebhookResponse, type WebhookRouteDeps } from "./webhooks-deps.js";

export function registerWebhookUpdateDeleteRoutes(
  router: Hono,
  deps: WebhookRouteDeps,
) {
  const { sql, urlPolicy, webhookRepo, auditRepo } = deps;
  // 3. PATCH /webhooks/:id - Update webhook
  router.patch("/webhooks/:id", requireAuth, async (c) => {
    const user = (c.get as (key: string) => unknown)("user") as AuthUser;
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
          detail: "Only admins can update outbound webhooks",
          code: "FORBIDDEN",
        }),
        403,
        { "Content-Type": "application/problem+json" },
      );
    }

    const input = await parseJsonBody(c, UpdateWebhookRequestSchema);

    if (input.url !== undefined) {
      await assertPublicHttpsUrl(input.url, urlPolicy);
    }

    const updated = await withTenant(
      sql,
      { organizationId: user.organizationId, userId: user.id },
      async (tx) => {
        const existing = await webhookRepo.getById(tx, webhookId);
        if (!existing) return null;

        const updateData: {
          name?: string;
          url?: string;
          secret?: string;
          events?: string[];
          enabled?: boolean;
        } = {};

        if (input.name !== undefined) updateData.name = input.name;
        if (input.url !== undefined) updateData.url = input.url;
        if (input.events !== undefined) updateData.events = input.events;
        if (input.enabled !== undefined) updateData.enabled = input.enabled;
        if (input.rotateSecret) {
          updateData.secret = generateWebhookSecret();
        }

        const res = await webhookRepo.update(tx, webhookId, updateData);

        if (res) {
          await auditRepo.log(tx, {
            action: "webhook.updated",
            actorId: user.id,
            resourceType: "webhook",
            resourceId: res.id,
            metadata: {
              before: {
                name: existing.name,
                url: existing.url,
                events: existing.events,
              },
              after: { name: res.name, url: res.url, events: res.events },
            },
          });
        }

        return res;
      },
    );

    if (!updated) {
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

    return c.json(
      toWebhookResponse(
        updated,
        input.rotateSecret ? updated.secret : undefined,
      ),
    );
  });

  // 4. DELETE /webhooks/:id - Delete webhook
  router.delete("/webhooks/:id", requireAuth, async (c) => {
    const user = (c.get as (key: string) => unknown)("user") as AuthUser;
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
          detail: "Only admins can delete outbound webhooks",
          code: "FORBIDDEN",
        }),
        403,
        { "Content-Type": "application/problem+json" },
      );
    }

    const deleted = await withTenant(
      sql,
      { organizationId: user.organizationId, userId: user.id },
      async (tx) => {
        const existing = await webhookRepo.getById(tx, webhookId);
        if (!existing) return false;

        await webhookRepo.delete(tx, webhookId);

        await auditRepo.log(tx, {
          action: "webhook.deleted",
          actorId: user.id,
          resourceType: "webhook",
          resourceId: webhookId,
          metadata: { name: existing.name, url: existing.url },
        });

        return true;
      },
    );

    if (!deleted) {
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

    return c.json({ success: true });
  });
}
