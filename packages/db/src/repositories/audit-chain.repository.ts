import type { TenantTx } from "../with-tenant.js";

/**
 * Action of the entry each daily ADM-002 verification run writes (worker
 * audit.verify-chain); GET /v1/audit/chain-status reads the newest one.
 */
export const AUDIT_CHAIN_VERIFIED_ACTION = "audit.chain_verified";

/** One broken link reported by the ADM-002 audit-chain verifier. */
export interface AuditChainProblem {
  seq: number;
  problem:
    | "broken_link"
    | "purged_row_present"
    | "missing_row"
    | "row_mismatch"
    | "unlinked_row";
}

/** The tenant's chain head, read on one snapshot (migration 0080). */
export interface AuditChainState {
  /** Newest link; null while the organization has no audit entry. */
  head: { seq: number; hash: string } | null;
  /** Hash of the link at the requested seq, if that link exists. */
  hashAtSeq: string | null;
  /** Committed entries without a link (always a finding). */
  unlinked: number;
}

/**
 * Read-only access to the ADM-002 audit_log hash chain through the
 * SECURITY DEFINER functions of migration 0080. The links table itself is
 * closed to the runtime roles. None of these calls takes the organization's
 * audit write lock, so verification never blocks audited writes.
 */
export class AuditChainRepository {
  async state(tx: TenantTx, seq: number | null): Promise<AuditChainState> {
    const rows = await tx<
      {
        headSeq: string | null;
        headHash: string | null;
        hashAtSeq: string | null;
        unlinked: string;
      }[]
    >`
      SELECT head_seq AS "headSeq", head_hash AS "headHash",
             hash_at_seq AS "hashAtSeq", unlinked
      FROM public.librehr_audit_chain_state(${seq}::bigint)
    `;
    const row = rows[0];
    return {
      head:
        row?.headSeq != null && row.headHash != null
          ? { seq: Number(row.headSeq), hash: row.headHash }
          : null,
      hashAtSeq: row?.hashAtSeq ?? null,
      unlinked: Number(row?.unlinked ?? 0),
    };
  }

  /** Problems among the links with seq in (afterSeq, afterSeq + limit]. */
  async verifyRange(
    tx: TenantTx,
    afterSeq: number,
    limit: number,
  ): Promise<AuditChainProblem[]> {
    const rows = await tx<
      { seq: string; problem: AuditChainProblem["problem"] }[]
    >`
      SELECT seq, problem
      FROM public.librehr_verify_audit_chain_range(${afterSeq}::bigint, ${limit}::bigint)
    `;
    return rows.map((r) => ({ seq: Number(r.seq), problem: r.problem }));
  }
}
