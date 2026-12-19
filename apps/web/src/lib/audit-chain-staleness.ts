/**
 * ADM-002: the worker verifies the audit-log chain daily, so a newest result
 * older than this means the job has stopped (worker down, queue stuck) and
 * the shown status no longer covers recent entries.
 */
export const AUDIT_CHAIN_STALE_HOURS = 48;

/**
 * Whether the verification recorded at `verifiedAt` (an ISO instant) is too
 * old to vouch for the chain at `now` (epoch milliseconds). An unreadable
 * instant counts as stale.
 *
 * @example
 * isAuditChainCheckStale("2026-01-15T03:00:00Z", Date.parse("2026-01-17T04:00:00Z")); // true
 */
export function isAuditChainCheckStale(
  verifiedAt: string,
  now: number,
): boolean {
  const at = Date.parse(verifiedAt);
  if (Number.isNaN(at)) return true;
  return now - at > AUDIT_CHAIN_STALE_HOURS * 3_600_000;
}
