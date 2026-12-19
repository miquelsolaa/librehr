// The SSRF guard lives in @librehr/db/outbound/url so the worker, which
// delivers webhook events, applies the same checks. This wrapper keeps the
// API's error contract: a refused URL is a 422 OUTBOUND_URL_NOT_ALLOWED.
import {
  assertPublicHttpsUrl as assertPublicHttpsUrlRaw,
  OutboundUrlNotAllowedError,
  resolveOutboundTarget as resolveOutboundTargetRaw,
  type OutboundTarget,
  type OutboundUrlPolicy,
} from "@librehr/db/outbound/url";
import { ValidationError } from "../errors/index.js";

export {
  systemHostResolver,
  type HostResolver,
  type OutboundTarget,
  type OutboundUrlPolicy,
} from "@librehr/db/outbound/url";

const MESSAGE = "The URL must be a public https:// address";

async function asValidationError<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    if (!(err instanceof OutboundUrlNotAllowedError)) throw err;
    throw new ValidationError({
      code: "OUTBOUND_URL_NOT_ALLOWED",
      detail: MESSAGE,
      issues: [{ field: "url", message: MESSAGE }],
    });
  }
}

/** See `assertPublicHttpsUrl` in @librehr/db/outbound/url; throws a ValidationError. */
export function assertPublicHttpsUrl(
  raw: string,
  policy: OutboundUrlPolicy,
): Promise<URL> {
  return asValidationError(() => assertPublicHttpsUrlRaw(raw, policy));
}

/** See `resolveOutboundTarget` in @librehr/db/outbound/url; throws a ValidationError. */
export function resolveOutboundTarget(
  raw: string,
  policy: OutboundUrlPolicy,
): Promise<OutboundTarget> {
  return asValidationError(() => resolveOutboundTargetRaw(raw, policy));
}
