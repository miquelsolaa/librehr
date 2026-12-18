import { describe, expect, it } from "vitest";
import type { AuditRepository, LogAuditEntryData, TenantTx } from "@librehr/db";
import {
  INSPECTOR_SUBJECT_IDS_MAX,
  logInspectorRead,
} from "../src/lib/inspector-access.js";

// TIM-008: the employee ids an unfiltered inspector read names, capped so a
// large organization cannot make one audit entry unbounded.
function recorder() {
  const logged: LogAuditEntryData[] = [];
  const repo = {
    log: (_tx: TenantTx, data: LogAuditEntryData) => {
      logged.push(data);
      return Promise.resolve();
    },
  } as unknown as AuditRepository;
  return { logged, repo };
}

const tx = {} as TenantTx;
const auditor = { id: "auditor-1", role: "auditor" };
const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

describe("logInspectorRead subject ids (TIM-008)", () => {
  it("lists distinct ids in sorted order", async () => {
    const { logged, repo } = recorder();
    const written = await logInspectorRead(repo, tx, auditor, {
      action: "inspector.shift_swaps_access",
      resourceType: "shift_swap",
      metadata: { count: 2 },
      subjectEmployeeIds: [id(2), id(1), id(2)],
    });
    expect(written).toBe(true);
    expect(logged).toEqual([
      expect.objectContaining({
        metadata: {
          count: 2,
          employeeIds: [id(1), id(2)],
          employeeIdsTruncated: false,
        },
      }),
    ]);
  });

  it("caps the list and flags the truncation", async () => {
    const { logged, repo } = recorder();
    const ids = Array.from({ length: INSPECTOR_SUBJECT_IDS_MAX + 20 }, (_, n) =>
      id(n),
    );
    await logInspectorRead(repo, tx, auditor, {
      action: "inspector.shift_roster_access",
      resourceType: "shift_assignment",
      subjectEmployeeIds: ids.reverse(),
    });
    const metadata = logged[0]?.metadata;
    expect(metadata?.["employeeIdsTruncated"]).toBe(true);
    expect(metadata?.["employeeIds"]).toEqual(
      ids.sort().slice(0, INSPECTOR_SUBJECT_IDS_MAX),
    );
  });

  it("writes nothing for another role", async () => {
    const { logged, repo } = recorder();
    const written = await logInspectorRead(
      repo,
      tx,
      { id: "admin-1", role: "admin" },
      {
        action: "inspector.shift_roster_access",
        resourceType: "shift_assignment",
        subjectEmployeeIds: [id(1)],
      },
    );
    expect(written).toBe(false);
    expect(logged).toEqual([]);
  });
});
