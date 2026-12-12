// Zod building blocks shared by the env schema fragments.
import { z } from "zod";

// Compose often passes `VAR=` for unset values; treat empty as missing so
// the dev default (or the production check) applies.
export const optionalString = z.preprocess(
  (v) => (v === "" ? undefined : v),
  z.string().optional(),
);
// Explicit opt-in flags: only "true"/"1" enable them; unset means off.
export const booleanFlag = z.preprocess(
  (v) => (typeof v === "string" ? v.trim().toLowerCase() : v),
  z
    .enum(["true", "false", "1", "0", ""])
    .optional()
    .transform((v) => v === "true" || v === "1"),
);
// An origin is scheme://host[:port]. A path never matches the browser's
// Origin header, so it is rejected as a misconfiguration.
function asOrigin(value: string): string | null {
  try {
    const u = new URL(value);
    const ok =
      (u.protocol === "https:" || u.protocol === "http:") &&
      u.origin === value.replace(/\/$/, "");
    return ok ? u.origin : null;
  } catch {
    return null;
  }
}
export const origin = z.string().transform((v, ctx) => {
  const parsed = asOrigin(v);
  if (!parsed) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "must be an http(s) origin without a path",
    });
    return z.NEVER;
  }
  return parsed;
});
export const originList = z.preprocess(
  (v) =>
    typeof v === "string"
      ? v
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
      : v,
  z.array(origin).default([]),
);

export const secret = (devDefault: string) =>
  z.preprocess(
    (v) => (v === "" ? undefined : v),
    z
      .string()
      .min(32, { message: "must be at least 32 characters" })
      .default(devDefault),
  );

/** A per-minute request limit: a whole number >= 0, where 0 means off. */
export const perMinuteLimit = (fallback: number) =>
  z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.coerce.number().int().min(0).max(1_000_000).default(fallback),
  );
