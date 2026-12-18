import { describe, expect, it } from "vitest";
import * as fc from "fast-check";
import {
  availableForLeaveType,
  type TypedLedgerAmount,
} from "../src/leave/balance-by-type.js";
import {
  availableAfterPending,
  checkLeaveBalance,
  type ReservingRequest,
} from "../src/leave/balance-reservation.js";

// LEA-004 / LEA-005: pending requests reserve balance; approval re-checks.
const VAC = "vac";
const PD = "pd";
const LIMITED: ReadonlySet<string> = new Set([VAC, PD]);

const accrual = (
  leaveTypeId: string | null,
  amount: number,
): TypedLedgerAmount => ({ leaveTypeId, entryType: "accrual", amount });
const req = (
  id: string,
  leaveTypeId: string,
  workingDays: number,
  status = "pending",
): ReservingRequest => ({ id, leaveTypeId, workingDays, status });

describe("availableAfterPending", () => {
  it("subtracts pending requests of the same limited type", () => {
    expect(
      availableAfterPending(
        [accrual(VAC, 22)],
        [req("r1", VAC, 15)],
        VAC,
        LIMITED,
      ),
    ).toBe(7);
  });

  it("ignores decided requests and the excluded one", () => {
    const requests = [
      req("r1", VAC, 5, "approved"),
      req("r2", VAC, 3, "rejected"),
      req("r3", VAC, 2, "cancelled"),
      req("r4", VAC, 4),
    ];
    expect(
      availableAfterPending([accrual(VAC, 22)], requests, VAC, LIMITED),
    ).toBe(18);
    expect(
      availableAfterPending([accrual(VAC, 22)], requests, VAC, LIMITED, "r4"),
    ).toBe(22);
  });

  it("does not let a type that is not balance-limited reserve anything", () => {
    expect(
      availableAfterPending(
        [accrual(null, 10)],
        [req("r1", "sick", 8)],
        VAC,
        LIMITED,
      ),
    ).toBe(10);
  });

  it("keeps half days exact", () => {
    expect(
      availableAfterPending(
        [accrual(VAC, 2.5)],
        [req("r1", VAC, 0.5), req("r2", VAC, 1.5)],
        VAC,
        LIMITED,
      ),
    ).toBe(0.5);
  });

  it("lets pending requests of another limited type reserve the legacy pool", () => {
    expect(
      availableAfterPending(
        [accrual(null, 10)],
        [req("r1", PD, 6)],
        VAC,
        LIMITED,
      ),
    ).toBe(4);
  });
});

describe("checkLeaveBalance", () => {
  it("refuses a request that overdraws the balance", () => {
    expect(
      checkLeaveBalance({
        availableDays: 7,
        requiredDays: 10,
        allowNegativeBalance: false,
      }),
    ).toEqual({ ok: false, remainingAfter: -3, shortfall: 3 });
  });

  it("allows an exact fit", () => {
    expect(
      checkLeaveBalance({
        availableDays: 0.5,
        requiredDays: 0.5,
        allowNegativeBalance: false,
      }),
    ).toEqual({ ok: true, remainingAfter: 0 });
  });

  it("allows a negative balance when the policy permits it", () => {
    expect(
      checkLeaveBalance({
        availableDays: 1.5,
        requiredDays: 3,
        allowNegativeBalance: true,
      }),
    ).toEqual({ ok: true, remainingAfter: -1.5 });
  });

  it("does not drift on cents of a day", () => {
    expect(
      checkLeaveBalance({
        availableDays: 0.3,
        requiredDays: 0.1 + 0.2,
        allowNegativeBalance: false,
      }).ok,
    ).toBe(true);
  });
});

// Simulates one employee: submissions are checked against the ledger minus
// pending reservations, approvals against the ledger alone, both without
// negative balances. Requests are whole or half days.
type Op =
  | { kind: "submit"; leaveTypeId: string; halfDays: number }
  | { kind: "approve" | "reject"; pick: number };

const op: fc.Arbitrary<Op> = fc.oneof(
  fc.record({
    kind: fc.constant("submit" as const),
    leaveTypeId: fc.constantFrom(VAC, PD),
    halfDays: fc.integer({ min: 1, max: 30 }),
  }),
  fc.record({
    kind: fc.constantFrom("approve" as const, "reject" as const),
    pick: fc.nat(),
  }),
);

const opening = fc.record({
  vac: fc.integer({ min: 0, max: 60 }).map((n) => n / 2),
  pd: fc.integer({ min: 0, max: 10 }).map((n) => n / 2),
  legacy: fc.integer({ min: 0, max: 20 }).map((n) => n / 2),
});

function simulate(
  start: { vac: number; pd: number; legacy: number },
  ops: readonly Op[],
) {
  const ledger: TypedLedgerAmount[] = [
    accrual(VAC, start.vac),
    accrual(PD, start.pd),
    accrual(null, start.legacy),
  ];
  const requests: ReservingRequest[] = [];
  let refusedApprovals = 0;
  for (const o of ops) {
    if (o.kind === "submit") {
      const check = checkLeaveBalance({
        availableDays: availableAfterPending(
          ledger,
          requests,
          o.leaveTypeId,
          LIMITED,
        ),
        requiredDays: o.halfDays / 2,
        allowNegativeBalance: false,
      });
      if (check.ok) {
        requests.push(
          req(`r${requests.length}`, o.leaveTypeId, o.halfDays / 2),
        );
      }
      continue;
    }
    const pending = requests.filter((r) => r.status === "pending");
    const target = pending[o.pick % Math.max(1, pending.length)];
    if (!target) continue;
    if (o.kind === "reject") {
      target.status = "rejected";
      continue;
    }
    const check = checkLeaveBalance({
      availableDays: availableForLeaveType(ledger, target.leaveTypeId, LIMITED),
      requiredDays: target.workingDays,
      allowNegativeBalance: false,
    });
    if (!check.ok) {
      refusedApprovals++;
      continue;
    }
    target.status = "approved";
    ledger.push({
      leaveTypeId: target.leaveTypeId,
      entryType: "usage",
      amount: -target.workingDays,
    });
  }
  return { ledger, requests, refusedApprovals };
}

describe("reservation invariants (property)", () => {
  it("approved usage never exceeds the entitlement", () => {
    fc.assert(
      fc.property(opening, fc.array(op, { maxLength: 40 }), (start, ops) => {
        const { requests } = simulate(start, ops);
        const usedCents = requests
          .filter((r) => r.status === "approved")
          .reduce((s, r) => s + Math.round(r.workingDays * 100), 0);
        const entitlementCents = Math.round(
          (start.vac + start.pd + start.legacy) * 100,
        );
        expect(usedCents).toBeLessThanOrEqual(entitlementCents);
      }),
    );
  });

  it("no limited type is ever left with a negative available balance", () => {
    fc.assert(
      fc.property(opening, fc.array(op, { maxLength: 40 }), (start, ops) => {
        const { ledger } = simulate(start, ops);
        for (const t of LIMITED) {
          expect(
            availableForLeaveType(ledger, t, LIMITED),
          ).toBeGreaterThanOrEqual(0);
        }
      }),
    );
  });

  it("pending reservations stay within the balance at all times", () => {
    fc.assert(
      fc.property(opening, fc.array(op, { maxLength: 40 }), (start, ops) => {
        const { ledger, requests } = simulate(start, ops);
        for (const t of LIMITED) {
          expect(
            availableAfterPending(ledger, requests, t, LIMITED),
          ).toBeGreaterThanOrEqual(0);
        }
      }),
    );
  });

  it("a request admitted under reservation is never refused at approval", () => {
    fc.assert(
      fc.property(opening, fc.array(op, { maxLength: 40 }), (start, ops) => {
        expect(simulate(start, ops).refusedApprovals).toBe(0);
      }),
    );
  });
});
