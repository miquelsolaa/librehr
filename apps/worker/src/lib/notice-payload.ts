import { z } from "zod";
import type { NoticeEmailData } from "@librehr/core/notice-email";

/**
 * Runtime schema of a `notice_email_outbox.payload` row (NOT-001). The API
 * writes it from core's {@link NoticeEmailData}; the worker reads it back
 * here. Core has no Zod, so the schema lives at this boundary and is locked
 * to core's type below: adding, removing or changing a template in core
 * fails the worker's typecheck until this schema matches, instead of every
 * such row failing at parse time in production.
 */
const base = { appUrl: z.string().url(), locale: z.enum(["ca", "es", "en"]) };

export const NoticePayloadSchema = z.discriminatedUnion("template", [
  z.object({
    ...base,
    template: z.literal("correction"),
    employeeName: z.string(),
    date: z.string(),
  }),
  z.object({ ...base, template: z.literal("document") }),
  z.object({
    ...base,
    template: z.literal("leave-requested"),
    employeeName: z.string(),
    range: z.string(),
  }),
  z.object({
    ...base,
    template: z.literal("leave-decided"),
    decision: z.enum(["approve", "reject"]),
    range: z.string(),
  }),
]);

/** Exact type equality: both directions must hold, member by member. */
type Equals<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2
    ? true
    : false;

/** Compile-time lock between the schema and core's type (never read). */
export const NOTICE_PAYLOAD_MATCHES_CORE: Equals<
  z.infer<typeof NoticePayloadSchema>,
  NoticeEmailData
> = true;

/** Recipient check before handing the address to the SMTP transport. */
export const NoticeRecipientSchema = z.string().email();
