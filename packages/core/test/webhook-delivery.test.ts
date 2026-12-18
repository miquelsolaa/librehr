import { describe, expect, it } from "vitest";
import fc from "fast-check";
import {
  buildWebhookRequest,
  isWebhookSuccess,
  verifyWebhookSignature,
  WEBHOOK_DELIVERY_EVENTS,
  WEBHOOK_MAX_ATTEMPTS,
  webhookRetryDelaySeconds,
} from "../src/webhooks/index.js";

describe("webhook delivery rules (ADM-006)", () => {
  it("lists every subscribable event and never test.ping", () => {
    expect(WEBHOOK_DELIVERY_EVENTS).toHaveLength(9);
    expect(WEBHOOK_DELIVERY_EVENTS).not.toContain("test.ping");
  });

  it("doubles the retry delay from one minute and caps it at four hours", () => {
    expect(
      Array.from({ length: WEBHOOK_MAX_ATTEMPTS - 1 }, (_, i) =>
        webhookRetryDelaySeconds(i + 1),
      ),
    ).toEqual([60, 120, 240, 480, 960, 1920, 3840]);
    expect(webhookRetryDelaySeconds(0)).toBe(60);
    expect(webhookRetryDelaySeconds(50)).toBe(4 * 60 * 60);
  });

  it("never shrinks the delay as attempts grow", () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 1000 }), (n) => {
        const delay = webhookRetryDelaySeconds(n);
        expect(webhookRetryDelaySeconds(n + 1)).toBeGreaterThanOrEqual(delay);
        expect(delay).toBeLessThanOrEqual(4 * 60 * 60);
      }),
    );
  });

  it("treats only 2xx as delivered", () => {
    expect(isWebhookSuccess(200)).toBe(true);
    expect(isWebhookSuccess(204)).toBe(true);
    expect(isWebhookSuccess(301)).toBe(false);
    expect(isWebhookSuccess(0)).toBe(false);
    expect(isWebhookSuccess(500)).toBe(false);
  });

  it("frames and signs a request a receiver can verify", () => {
    const timestamp = Math.floor(Date.now() / 1000);
    const { body, headers } = buildWebhookRequest({
      deliveryId: "d-1",
      event: "employee.created",
      organizationId: "org-1",
      occurredAt: "2026-12-18T10:00:00.000Z",
      data: { employeeId: "e-1" },
      secret: "whsec_test",
      timestamp,
    });
    expect(JSON.parse(body)).toEqual({
      id: "d-1",
      event: "employee.created",
      timestamp: "2026-12-18T10:00:00.000Z",
      organizationId: "org-1",
      data: { employeeId: "e-1" },
    });
    expect(headers["X-LibreHR-Delivery"]).toBe("d-1");
    expect(headers["X-LibreHR-Event"]).toBe("employee.created");
    expect(headers["X-LibreHR-Timestamp"]).toBe(String(timestamp));
    const signature = headers["X-LibreHR-Signature-256"] ?? "";
    expect(verifyWebhookSignature(body, signature, "whsec_test")).toBe(true);
    expect(verifyWebhookSignature(body, signature, "whsec_other")).toBe(false);
  });
});
