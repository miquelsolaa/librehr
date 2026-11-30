import type { DocumentRateLimits } from "./document-rate-limits.js";
import type { InvitationRateLimits } from "./invitation-rate-limits.js";

type Window = { windowMs: number; max: number };

/**
 * Per-route rate limit overrides, grouped so tests tune one limit without
 * a new top-level AppDependencies field per route. Each default lives next
 * to its route.
 */
export interface RateLimitOverrides {
  /** AUTH-001, AUTH-005; defaults in DEFAULT_INVITATION_RATE_LIMITS. */
  invitations?: Partial<InvitationRateLimits> | undefined;
  /** Defaults in DEFAULT_DOCUMENT_RATE_LIMITS. */
  documents?: Partial<DocumentRateLimits> | undefined;
  /** Employee CSV import (default 10 per minute per user). */
  employeeImport?: Window | undefined;
  /** Report exports (default 10 per minute per user). */
  reportExport?: Window | undefined;
  /** DSR export (default 5 per minute per user). */
  dsrExport?: Window | undefined;
  /** Webhook test (default 10 per minute per user). */
  webhookTest?: Window | undefined;
}
