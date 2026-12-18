import { z } from "zod";
import {
  withTenant,
  AuditChainRepository,
  AuditRepository,
  type AuditChainProblem,
  type Sql,
} from "@librehr/db";

/** Action of the entry each run writes (read back by GET /v1/audit/chain-status). */
export const AUDIT_CHAIN_VERIFIED_ACTION = "audit.chain_verified";

/** Issues kept in the job output; the counts always cover every link. */
const MAX_REPORTED_ISSUES = 100;

/**
 * `tail_rewound`: the head recorded by the previous run no longer exists
 * with the same hash, so links were removed or rewritten since.
 */
export type AuditLogChainProblemKind =
  AuditChainProblem["problem"] | "tail_rewound";

/** The head a previous run recorded; anything else is ignored. */
const RecordedHeadSchema = z.object({
  head: z.object({ seq: z.number().int().min(1), hash: z.string().min(1) }),
});

export interface AuditLogChainReport {
  status: "verified" | "tampered";
  /** Links checked: every seq up to the head read at the start of the run. */
  linksChecked: number;
  problemCount: number;
  /** Problem counts per kind, ids-free. */
  problems: Partial<Record<AuditLogChainProblemKind, number>>;
  /** Seq and kind only, capped at {@link MAX_REPORTED_ISSUES}. */
  issues: Array<{ seq: number | null; kind: AuditLogChainProblemKind }>;
  head: { seq: number; hash: string } | null;
}

/**
 * Verifies one organization's ADM-002 audit_log hash chain (migration
 * 0078) in seq windows of `batchSize`, each in its own short transaction.
 * Rows and links commit together and verification takes no lock (0080), so
 * each window is consistent and audited writes never wait for it.
 *
 * The run writes one `audit.chain_verified` entry with the status, counts
 * and head (seq and hash only, never entry contents), and checks the head the
 * previous run recorded, so history re-hashed consistently since then is
 * caught as `tail_rewound`. That entry joins the same chain, so it cannot
 * prove a tail removed together with it (D-35): the job also logs the head,
 * and log storage the database owner cannot rewrite is the external anchor
 * (COMPLIANCE.md).
 */
export async function verifyAuditLogChain(
  sql: Sql,
  organizationId: string,
  runDate: string,
  batchSize: number,
): Promise<AuditLogChainReport> {
  const tenant = { organizationId };
  const chainRepo = new AuditChainRepository();
  const auditRepo = new AuditRepository();

  // One snapshot: the previous run's head and whether it still exists.
  const { state, previous } = await withTenant(sql, tenant, async (tx) => {
    const last = await auditRepo.latestByAction(
      tx,
      AUDIT_CHAIN_VERIFIED_ACTION,
    );
    const parsed = RecordedHeadSchema.safeParse(last?.metadata);
    const prev = parsed.success ? parsed.data.head : null;
    return {
      state: await chainRepo.state(tx, prev?.seq ?? null),
      previous: prev,
    };
  });

  const problems: AuditLogChainReport["problems"] = {};
  const issues: AuditLogChainReport["issues"] = [];
  const add = (kind: AuditLogChainProblemKind, seq: number | null, n = 1) => {
    problems[kind] = (problems[kind] ?? 0) + n;
    if (issues.length < MAX_REPORTED_ISSUES) issues.push({ seq, kind });
  };

  const target = state.head?.seq ?? 0;
  for (let after = 0; after < target; after += batchSize) {
    const found = await withTenant(sql, tenant, (tx) =>
      chainRepo.verifyRange(tx, after, Math.min(batchSize, target - after)),
    );
    for (const p of found) add(p.problem, p.seq);
  }
  if (state.unlinked > 0) add("unlinked_row", null, state.unlinked);
  if (previous && state.hashAtSeq !== previous.hash) {
    add("tail_rewound", previous.seq);
  }

  const problemCount = Object.values(problems).reduce((a, b) => a + b, 0);
  const report: AuditLogChainReport = {
    status: problemCount > 0 ? "tampered" : "verified",
    linksChecked: target,
    problemCount,
    problems,
    issues,
    head: state.head,
  };

  await withTenant(sql, tenant, (tx) =>
    auditRepo.log(tx, {
      action: AUDIT_CHAIN_VERIFIED_ACTION,
      resourceType: "audit_chain",
      metadata: {
        runDate,
        status: report.status,
        linksChecked: report.linksChecked,
        problemCount,
        problems,
        head: report.head,
      },
    }),
  );
  return report;
}
