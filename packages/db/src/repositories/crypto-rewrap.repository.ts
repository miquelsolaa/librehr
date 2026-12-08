import type { Sql, TransactionSql } from "postgres";
import { withTenant } from "../with-tenant.js";
import { EnvelopeError, getEnvelopeKeyring } from "../crypto/envelope.js";
import {
  openColumn,
  sealColumn,
  storedEnvelopeVersion,
  type EncryptedColumnRef,
} from "../crypto/encrypted-columns.js";
import { AuditRepository } from "./audit.repository.js";

/**
 * Operator re-encryption of stored secrets (EMP-004, sec-db findings 5b and
 * 5d): every encrypted column value that is a version 1 envelope, a version 2
 * envelope under a key other than the active one, or a legacy plaintext SSO
 * client secret or TOTP secret is rewritten as a version 2 envelope under the
 * active key, bound to its row. Run as the schema owner, which is bound by
 * FORCE RLS: tenant tables are rewritten one organization at a time inside
 * `withTenant`, `users` (not a tenant table) in a pass of its own.
 *
 * Values are only ever held in memory; logs and the audit row carry counts,
 * table and column names and row ids.
 */

/** Per column: how many stored values were seen and what happened to them. */
export interface RewrapColumnCounts {
  /** Non-null values examined. */
  scanned: number;
  /** Already version 2 under the active key: left alone. */
  current: number;
  /** Rewritten (or, in a dry run, that would be rewritten). */
  rewrapped: number;
  /** Could not be decrypted (unknown key, wrong row, tampered, malformed). */
  failed: number;
  /** Changed by someone else between read and write: left to its new value. */
  changed: number;
}

/** Counts keyed by `<table>.<column>`. */
export type RewrapCounts = Record<string, RewrapColumnCounts>;

/** Structured sink for progress and failures; pino's logger fits it. */
export interface RewrapLogger {
  info(entry: Record<string, unknown>): void;
  warn(entry: Record<string, unknown>): void;
}

export interface RewrapOptions {
  /** Read and decrypt everything, write nothing (no rows, no audit entry). */
  dryRun?: boolean | undefined;
  /** Rows read per transaction. */
  batchSize?: number | undefined;
  logger?: RewrapLogger | undefined;
}

type Tx = TransactionSql;

interface ColumnSpec {
  column: string;
  ref: (row: Record<string, unknown>) => EncryptedColumnRef;
  /**
   * Whether a value that is not an envelope is a legacy plaintext secret the
   * reader still accepts (and so must be encrypted), rather than a failure.
   */
  isLegacyPlaintext: (stored: string) => boolean;
}

interface TableSpec {
  table: "employees" | "sso_configurations" | "users" | "webhooks";
  columns: ColumnSpec[];
}

const never = () => false;

const TENANT_TABLES: TableSpec[] = [
  {
    table: "employees",
    columns: (["national_id_encrypted", "iban_encrypted"] as const).map(
      (column) => ({
        column,
        ref: (row) => ({
          table: "employees",
          column,
          organizationId: String(row["organization_id"]),
          rowId: String(row["id"]),
        }),
        isLegacyPlaintext: never,
      }),
    ),
  },
  {
    table: "sso_configurations",
    columns: [
      {
        column: "client_secret",
        ref: (row) => ({
          table: "sso_configurations",
          column: "client_secret",
          organizationId: String(row["organization_id"]),
          rowId: String(row["id"]),
        }),
        // Same rule as decryptStoredClientSecret (sso.repository.ts).
        isLegacyPlaintext: (stored) => storedEnvelopeVersion(stored) === null,
      },
    ],
  },
  {
    // Webhook signing secrets were plaintext before D-7. The repository
    // still reads a plaintext row, and this pass seals it.
    table: "webhooks",
    columns: [
      {
        column: "secret",
        ref: (row) => ({
          table: "webhooks",
          column: "secret",
          organizationId: String(row["organization_id"]),
          rowId: String(row["id"]),
        }),
        isLegacyPlaintext: (stored) => storedEnvelopeVersion(stored) === null,
      },
    ],
  },
];

// The pending and active TOTP secrets share one context (encrypted-columns.ts).
const userRef = (row: Record<string, unknown>): EncryptedColumnRef => ({
  table: "users",
  column: "two_factor_secret",
  rowId: String(row["id"]),
});

const USERS_TABLE: TableSpec = {
  table: "users",
  columns: [
    {
      column: "two_factor_secret",
      ref: userRef,
      // Same rule as the user repository: a Base32 secret never starts with "{".
      isLegacyPlaintext: (stored) => !stored.trimStart().startsWith("{"),
    },
    {
      column: "two_factor_pending_secret",
      ref: userRef,
      isLegacyPlaintext: never,
    },
  ],
};

function envelopeKeyId(stored: string): string | null {
  try {
    const parsed = JSON.parse(stored) as { keyId?: unknown };
    return typeof parsed.keyId === "string" ? parsed.keyId : null;
  } catch {
    return null;
  }
}

type Decision =
  | { outcome: "current" }
  | { outcome: "rewrap"; plaintext: string }
  | { outcome: "failed"; code: string };

function decide(
  stored: string,
  spec: ColumnSpec,
  ref: EncryptedColumnRef,
  activeId: string,
): Decision {
  const version = storedEnvelopeVersion(stored);
  if (version === null) {
    return spec.isLegacyPlaintext(stored)
      ? { outcome: "rewrap", plaintext: stored }
      : { outcome: "failed", code: "ENVELOPE_MALFORMED" };
  }
  if (version === 2 && envelopeKeyId(stored) === activeId) {
    return { outcome: "current" };
  }
  try {
    return { outcome: "rewrap", plaintext: openColumn(stored, ref) };
  } catch (err) {
    if (err instanceof EnvelopeError)
      return { outcome: "failed", code: err.code };
    throw err;
  }
}

function emptyCounts(): RewrapColumnCounts {
  return { scanned: 0, current: 0, rewrapped: 0, failed: 0, changed: 0 };
}

/**
 * Rewrites one table in keyset-ordered batches, each batch in a transaction
 * opened by `inTx` (a tenant transaction for tenant tables). An UPDATE only
 * applies while the column still holds the value that was read, so a
 * concurrent save is never overwritten.
 */
async function rewrapTable(
  spec: TableSpec,
  inTx: <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>,
  activeId: string,
  options: RewrapOptions,
  counts: RewrapCounts,
): Promise<void> {
  const batchSize = options.batchSize ?? 200;
  const columns = spec.columns.map((c) => c.column);
  for (const c of columns) counts[`${spec.table}.${c}`] ??= emptyCounts();

  let after = "00000000-0000-0000-0000-000000000000";
  for (;;) {
    const rows = await inTx(async (tx) => {
      const batch = await tx<Record<string, unknown>[]>`
        SELECT ${tx(["id", ...(spec.table === "users" ? [] : ["organization_id"]), ...columns])}
        FROM ${tx(spec.table)}
        WHERE id > ${after}
          AND (${tx.unsafe(columns.map((c) => `"${c}" IS NOT NULL`).join(" OR "))})
        ORDER BY id
        LIMIT ${batchSize}
      `;
      for (const row of batch) {
        for (const columnSpec of spec.columns) {
          const stored = row[columnSpec.column];
          if (typeof stored !== "string") continue;
          const key = `${spec.table}.${columnSpec.column}`;
          const tally = counts[key] as RewrapColumnCounts;
          tally.scanned += 1;
          const ref = columnSpec.ref(row);
          const decision = decide(stored, columnSpec, ref, activeId);
          if (decision.outcome === "current") {
            tally.current += 1;
            continue;
          }
          if (decision.outcome === "failed") {
            tally.failed += 1;
            options.logger?.warn({
              msg: "crypto rewrap: value cannot be decrypted, left unchanged",
              table: spec.table,
              column: columnSpec.column,
              rowId: ref.rowId,
              code: decision.code,
            });
            continue;
          }
          if (options.dryRun) {
            tally.rewrapped += 1;
            continue;
          }
          const result = await tx`
            UPDATE ${tx(spec.table)}
            SET ${tx(columnSpec.column)} = ${sealColumn(decision.plaintext, ref)}
            WHERE id = ${ref.rowId} AND ${tx(columnSpec.column)} = ${stored}
          `;
          if (result.count === 1) tally.rewrapped += 1;
          else tally.changed += 1;
        }
      }
      return batch;
    });
    const last = rows[rows.length - 1];
    if (!last) break;
    after = String(last["id"]);
    if (rows.length < batchSize) break;
  }
}

function hasWork(counts: RewrapCounts): boolean {
  return Object.values(counts).some((c) => c.rewrapped > 0 || c.failed > 0);
}

/** Ids of every organization, for the operator to rewrap one by one. */
export async function listOrganizationIdsForRewrap(
  sql: Sql,
): Promise<string[]> {
  const rows = await sql<
    { id: string }[]
  >`SELECT id FROM organizations ORDER BY id`;
  return rows.map((r) => r.id);
}

/**
 * Rewraps the encrypted columns of one organization's tenant tables. Every
 * read and write runs inside `withTenant` for that organization, so RLS keeps
 * it to its own rows. Unless it is a dry run, it writes one audit entry
 * (`crypto.rewrap`, counts only) when something was rewritten or failed.
 *
 * @example
 * const counts = await rewrapOrganization(ownerSql, orgId, { logger });
 * counts["employees.iban_encrypted"]?.rewrapped; // e.g. 12
 */
export async function rewrapOrganization(
  sql: Sql,
  organizationId: string,
  options: RewrapOptions = {},
): Promise<RewrapCounts> {
  const activeId = getEnvelopeKeyring().activeId;
  const counts: RewrapCounts = {};
  const inTenant = <T>(fn: (tx: Tx) => Promise<T>) =>
    withTenant(sql, { organizationId }, (tx) => fn(tx));
  for (const spec of TENANT_TABLES) {
    await rewrapTable(spec, inTenant, activeId, options, counts);
  }
  if (!options.dryRun && hasWork(counts)) {
    await withTenant(sql, { organizationId }, (tx) =>
      new AuditRepository().log(tx, {
        actorId: null,
        action: "crypto.rewrap",
        resourceType: "organization",
        resourceId: organizationId,
        metadata: { keyId: activeId, counts },
      }),
    );
  }
  options.logger?.info({
    msg: "crypto rewrap: organization done",
    organizationId,
    dryRun: options.dryRun === true,
    counts,
  });
  return counts;
}

/**
 * Rewraps the TOTP secrets in `users`, which is not a tenant table and so has
 * no audit entry of its own; the counts are logged.
 */
export async function rewrapUserSecrets(
  sql: Sql,
  options: RewrapOptions = {},
): Promise<RewrapCounts> {
  const activeId = getEnvelopeKeyring().activeId;
  const counts: RewrapCounts = {};
  const inTx = <T>(fn: (tx: Tx) => Promise<T>) =>
    sql.begin((tx) => fn(tx)) as Promise<T>;
  await rewrapTable(USERS_TABLE, inTx, activeId, options, counts);
  options.logger?.info({
    msg: "crypto rewrap: users done",
    dryRun: options.dryRun === true,
    counts,
  });
  return counts;
}

/** Adds `more` into `total`, column by column. */
export function addRewrapCounts(total: RewrapCounts, more: RewrapCounts): void {
  for (const [key, c] of Object.entries(more)) {
    const t = (total[key] ??= emptyCounts());
    t.scanned += c.scanned;
    t.current += c.current;
    t.rewrapped += c.rewrapped;
    t.failed += c.failed;
    t.changed += c.changed;
  }
}
