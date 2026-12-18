import { z } from "zod";

/**
 * AUTH-001: an account's login address as the API receives it. Trimmed and
 * lower-cased before validation, so `Ana@Example.com ` and `ana@example.com`
 * name the same account (accounts are matched on lower(email), migration
 * 0081). 320 is the longest address RFC 5321 allows.
 *
 * @example
 * AccountEmailSchema.parse(" Ana@Example.com ") // "ana@example.com"
 */
export const AccountEmailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(320)
  .pipe(z.email());
