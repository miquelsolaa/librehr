import { randomUUID } from "node:crypto";
import type { TenantTx } from "../with-tenant.js";
import {
  TIME_CHAIN_HASH_VERSION,
  type TimeChainLink,
  type TimeChainSigner,
  type TimeEventKind,
  type TimeEventOrigin,
  type TimeEventRow,
} from "./time-event.types.js";

export * from "./time-event.types.js";

function eventColumns(tx: TenantTx) {
  return tx`
    id, organization_id as "organizationId", employee_id as "employeeId",
    event_type as "eventType", occurred_at as "occurredAt", recorded_at as "recordedAt",
    source, actor_id as "actorId", ref_event_id as "refEventId",
    reason, prev_hash as "prevHash", hash, hash_version as "hashVersion",
    seq::float8 as "seq", created_at as "createdAt"
  `;
}

interface AppendEventInput {
  organizationId: string;
  employeeId: string;
  eventType: TimeEventKind;
  occurredAt?: Date | undefined;
  source: TimeEventOrigin;
  actorId: string;
  refEventId?: string | null | undefined;
  reason?: string | null | undefined;
}

/** Serializes the writers of one employee's chain until the transaction ends. */
async function lockChain(
  tx: TenantTx,
  organizationId: string,
  employeeId: string,
): Promise<void> {
  const lockKey = `time_chain:${organizationId}:${employeeId}`;
  await tx`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`;
}

export class TimeRepository {
  /**
   * Loads one event of one employee through the RLS-scoped transaction, or
   * null. Another tenant's event, a colleague's event and an unknown id all
   * give null, so callers can answer them identically (TIM-003 references).
   */
  /**
   * Serializes writers of the employee's chain until the transaction ends,
   * so a caller can read the current clock status and append the next punch
   * without a concurrent punch in between. Re-entrant within a transaction.
   */
  async lockEmployeeChain(
    tx: TenantTx,
    organizationId: string,
    employeeId: string,
  ): Promise<void> {
    await lockChain(tx, organizationId, employeeId);
  }

  async findEventForEmployee(
    tx: TenantTx,
    eventId: string,
    employeeId: string,
  ): Promise<TimeEventRow | null> {
    const rows = await tx<TimeEventRow[]>`
      SELECT ${eventColumns(tx)}
      FROM time_events
      WHERE id = ${eventId} AND employee_id = ${employeeId}
      LIMIT 1
    `;
    return rows[0] ?? null;
  }

  /**
   * Appends an immutable, tamper-evident time event to the employee's v2 hash
   * chain (TIM-002). This is the only write path for `time_events`.
   *
   * A transaction-scoped advisory lock on (organization, employee) serializes
   * the writers of one chain, so reading the previous link and inserting the
   * next one cannot interleave and fork it (the unique index on seq is the
   * backstop). The chain is ordered by `seq`, not `occurred_at`, so events
   * dated in the past still link in the order they were recorded.
   * `recordedAt` is taken once and used for both the stored column and the hash.
   */
  async appendEvent(
    tx: TenantTx,
    sign: TimeChainSigner,
    data: AppendEventInput,
  ): Promise<TimeEventRow> {
    await lockChain(tx, data.organizationId, data.employeeId);

    const previous = await tx<{ seq: number; hash: string }[]>`
      SELECT seq::float8 as "seq", hash
      FROM time_events
      WHERE organization_id = ${data.organizationId}
        AND employee_id = ${data.employeeId}
        AND seq IS NOT NULL
      ORDER BY seq DESC
      LIMIT 1
    `;
    const prev = previous[0];

    const recordedAt = new Date();
    const occurredAt = data.occurredAt ?? recordedAt;
    const link: TimeChainLink = {
      id: randomUUID(),
      organizationId: data.organizationId,
      employeeId: data.employeeId,
      seq: prev ? prev.seq + 1 : 1,
      eventType: data.eventType,
      occurredAt: occurredAt.toISOString(),
      recordedAt: recordedAt.toISOString(),
      source: data.source,
      actorId: data.actorId,
      refEventId: data.refEventId ?? null,
      reason: data.reason ?? null,
      prevHash: prev?.hash ?? null,
    };
    const hash = sign(link);

    const rows = await tx<TimeEventRow[]>`
      INSERT INTO time_events (
        id, organization_id, employee_id, event_type, occurred_at, recorded_at,
        source, actor_id, ref_event_id, reason, prev_hash, hash, hash_version, seq
      ) VALUES (
        ${link.id},
        ${link.organizationId},
        ${link.employeeId},
        ${link.eventType},
        ${link.occurredAt}::timestamptz,
        ${link.recordedAt}::timestamptz,
        ${link.source},
        ${link.actorId},
        ${link.refEventId},
        ${link.reason},
        ${link.prevHash},
        ${hash},
        ${TIME_CHAIN_HASH_VERSION},
        ${link.seq}
      )
      RETURNING ${eventColumns(tx)}
    `;

    // Same transaction and lock as the event: the anchor always names the
    // newest link, so a later deletion of the chain's tail is detectable.
    await tx`
      INSERT INTO time_event_chain_heads (
        organization_id, employee_id, last_seq, last_hash
      ) VALUES (
        ${link.organizationId}, ${link.employeeId}, ${link.seq}, ${hash}
      )
      ON CONFLICT (organization_id, employee_id) DO UPDATE
        SET last_seq = EXCLUDED.last_seq,
            last_hash = EXCLUDED.last_hash,
            updated_at = now()
    `;

    return rows[0]!;
  }

  /**
   * Appends a punch dated by the client, once (TIM-001 offline replay). The
   * client's instant is its idempotency key: a replay with the same type,
   * time, source and actor returns the stored event instead of adding a
   * second one. The check runs under the chain lock, so concurrent replays
   * cannot both insert. Outside the clock window callers disable insertion,
   * and a missing match returns null. `beforeCreate` runs under the lock only
   * when a new event is about to be inserted (a replay is never re-checked),
   * and may throw to refuse it.
   */
  async appendEventOnce(
    tx: TenantTx,
    sign: TimeChainSigner,
    data: AppendEventInput & { occurredAt: Date },
    allowCreate: boolean,
    beforeCreate?: () => Promise<void>,
  ): Promise<{ event: TimeEventRow; created: boolean } | null> {
    await lockChain(tx, data.organizationId, data.employeeId);
    const existing = await tx<TimeEventRow[]>`
      SELECT ${eventColumns(tx)}
      FROM time_events
      WHERE organization_id = ${data.organizationId}
        AND employee_id = ${data.employeeId}
        AND occurred_at = ${data.occurredAt.toISOString()}::timestamptz
        AND event_type = ${data.eventType}
        AND source = ${data.source}
        AND actor_id = ${data.actorId}
        AND seq IS NOT NULL
      ORDER BY seq
      LIMIT 1
    `;
    if (existing[0]) return { event: existing[0], created: false };
    if (!allowCreate) return null;
    await beforeCreate?.();
    return { event: await this.appendEvent(tx, sign, data), created: true };
  }

  /** The anchored newest link of an employee's chain (TIM-002), if any. */
  async getChainHead(
    tx: TenantTx,
    employeeId: string,
  ): Promise<{ seq: number; hash: string } | null> {
    const rows = await tx<{ seq: number; hash: string }[]>`
      SELECT last_seq::float8 as "seq", last_hash as "hash"
      FROM time_event_chain_heads
      WHERE employee_id = ${employeeId}
      LIMIT 1
    `;
    return rows[0] ?? null;
  }

  /** One page of an employee's chained rows, in chain order, after `afterSeq`. */
  async listChainPage(
    tx: TenantTx,
    employeeId: string,
    afterSeq: number,
    limit: number,
  ): Promise<TimeEventRow[]> {
    return tx<TimeEventRow[]>`
      SELECT ${eventColumns(tx)}
      FROM time_events
      WHERE employee_id = ${employeeId}
        AND seq IS NOT NULL
        AND seq > ${afterSeq}
      ORDER BY seq ASC
      LIMIT ${limit}
    `;
  }

  /** One page of rows without a chain position (legacy v1 rows), by id. */
  async listUnchainedPage(
    tx: TenantTx,
    employeeId: string,
    afterId: string | null,
    limit: number,
  ): Promise<TimeEventRow[]> {
    return tx<TimeEventRow[]>`
      SELECT ${eventColumns(tx)}
      FROM time_events
      WHERE employee_id = ${employeeId}
        AND seq IS NULL
        AND (${afterId}::uuid IS NULL OR id > ${afterId}::uuid)
      ORDER BY id ASC
      LIMIT ${limit}
    `;
  }

  /**
   * Employees of the current tenant that have at least one time event or a
   * chain anchor (an anchor without rows means the whole chain was removed).
   */
  async listEmployeesWithEvents(tx: TenantTx): Promise<string[]> {
    const rows = await tx<{ employeeId: string }[]>`
      SELECT employee_id as "employeeId" FROM time_events
      UNION
      SELECT employee_id FROM time_event_chain_heads
      ORDER BY 1
    `;
    return rows.map((r) => r.employeeId);
  }

  /**
   * TIM-003: employees with a user account and at least one time event on
   * local day `date` of their business zone (location, else organization),
   * with that zone. Employees in `alsoEmployeeIds` with a user account are
   * listed even without an event that day (a night shift left open).
   */
  async listUsersWithEventsOnLocalDay(
    tx: TenantTx,
    date: string,
    alsoEmployeeIds: readonly string[] = [],
  ): Promise<{ employeeId: string; userId: string; timeZone: string }[]> {
    const orgId = tx.__tenantContext.organizationId;
    return tx<{ employeeId: string; userId: string; timeZone: string }[]>`
      SELECT e.id as "employeeId", e.user_id as "userId",
             COALESCE(l.timezone, o.timezone) as "timeZone"
      FROM employees e
      JOIN organizations o ON o.id = e.organization_id
      LEFT JOIN locations l
        ON l.id = e.location_id AND l.organization_id = e.organization_id
      WHERE e.organization_id = ${orgId}
        AND e.user_id IS NOT NULL
        AND (
          -- A text array literal, so an empty list needs no special case;
          -- the uuid cast rejects anything that is not an id.
          e.id = ANY(${`{${alsoEmployeeIds.join(",")}}`}::uuid[])
          OR EXISTS (
            SELECT 1 FROM time_events te
            WHERE te.employee_id = e.id AND te.organization_id = ${orgId}
              AND te.occurred_at >= (${date}::date::timestamp
                AT TIME ZONE COALESCE(l.timezone, o.timezone))
              AND te.occurred_at < ((${date}::date + 1)::timestamp
                AT TIME ZONE COALESCE(l.timezone, o.timezone))
          )
        )
      ORDER BY e.id
    `;
  }

  async getLatestEvent(
    tx: TenantTx,
    employeeId: string,
  ): Promise<TimeEventRow | null> {
    const rows = await tx<TimeEventRow[]>`
      SELECT ${eventColumns(tx)}
      FROM time_events
      WHERE employee_id = ${employeeId}
      ORDER BY occurred_at DESC, created_at DESC
      LIMIT 1
    `;
    return rows[0] ?? null;
  }

  async getEventsForEmployee(
    tx: TenantTx,
    employeeId: string,
    startDate?: string | undefined,
    endDate?: string | undefined,
  ): Promise<TimeEventRow[]> {
    return tx<TimeEventRow[]>`
      SELECT ${eventColumns(tx)}
      FROM time_events
      WHERE employee_id = ${employeeId}
        AND (${startDate ?? null}::timestamptz IS NULL OR occurred_at >= ${startDate ?? null}::timestamptz)
        AND (${endDate ?? null}::timestamptz IS NULL OR occurred_at <= ${endDate ?? null}::timestamptz)
      ORDER BY occurred_at ASC
    `;
  }

  /**
   * Employees' events that occurred in `[from, to)` (ISO instants), plus
   * every event linked to them through TIM-003 corrections, in either
   * direction and transitively: the originals a correction refers to and the
   * corrections of an original, even when those occurred outside the window.
   * Folding these gives the same sessions inside the window as folding the
   * whole history, without reading it. Ordered by `occurred_at`.
   */
  async getEventsForPeriod(
    tx: TenantTx,
    employeeId: string | readonly string[],
    from: string,
    to: string,
  ): Promise<TimeEventRow[]> {
    const ids = typeof employeeId === "string" ? [employeeId] : [...employeeId];
    const orgId = tx.__tenantContext.organizationId;
    return tx<TimeEventRow[]>`
      WITH RECURSIVE related(id, employee_id, ref_event_id) AS (
        SELECT id, employee_id, ref_event_id FROM time_events
        WHERE organization_id = ${orgId} AND employee_id = ANY(${ids}::uuid[])
          AND occurred_at >= ${from}::timestamptz
          AND occurred_at < ${to}::timestamptz
        UNION
        SELECT t.id, t.employee_id, t.ref_event_id
        FROM time_events t
        JOIN related r ON t.employee_id = r.employee_id
          AND (t.id = r.ref_event_id OR t.ref_event_id = r.id)
        WHERE t.organization_id = ${orgId}
      )
      SELECT ${eventColumns(tx)}
      FROM time_events
      WHERE organization_id = ${orgId} AND id IN (SELECT id FROM related)
      ORDER BY occurred_at ASC, seq ASC NULLS FIRST, id ASC
    `;
  }
}
