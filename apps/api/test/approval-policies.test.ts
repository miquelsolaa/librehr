import { describe, expect, it } from "vitest";
import type { PolicyUserContext } from "../src/policies/can.js";
import type { ScopedEmployee } from "../src/policies/context.js";
import {
  approvesForOthers,
  canDecideCorrection,
  canDecideLeave,
  hasOtherLeaveDecider,
  honouredDelegations,
} from "../src/policies/approvals.js";

describe("approval predicates (LEA-004, LEA-008, TIM-003)", () => {
  const org = "org-a";
  const person = (
    id: string,
    managerId: string | null = null,
  ): ScopedEmployee => ({
    id,
    organizationId: org,
    userId: `user-${id}`,
    managerId,
    departmentId: null,
    locationId: null,
  });
  const ctx = (
    id: string,
    role: string,
    reports: string[] = [],
  ): PolicyUserContext => ({
    userId: `user-${id}`,
    employeeId: id,
    organizationId: org,
    role,
    reports,
  });

  const manager = ctx("pere", "manager", ["laia"]);
  const admin = ctx("marta", "admin");
  const delegate = ctx("joan", "employee");
  const auditor = ctx("anna", "auditor");
  const laia = person("laia", "pere");
  const other = person("other", "someone-else");

  it("lets a manager decide a direct report's leave and correction", () => {
    expect(canDecideLeave(manager, laia, [])).toBe(true);
    expect(canDecideCorrection(manager, laia)).toBe(true);
    expect(canDecideLeave(manager, other, [])).toBe(false);
    expect(canDecideCorrection(manager, other)).toBe(false);
  });

  it("never lets anyone decide their own request, admins included", () => {
    expect(canDecideLeave(admin, person("marta"), [])).toBe(false);
    expect(canDecideCorrection(admin, person("marta"))).toBe(false);
    expect(canDecideLeave(manager, person("pere"), [])).toBe(false);
    expect(canDecideLeave(delegate, person("joan", "pere"), ["pere"])).toBe(
      false,
    );
  });

  it("lets a delegate decide leave, but not corrections, for the delegating manager's team", () => {
    expect(canDecideLeave(delegate, laia, ["pere"])).toBe(true);
    expect(canDecideLeave(delegate, laia, [])).toBe(false);
    expect(canDecideLeave(delegate, other, ["pere"])).toBe(false);
    expect(canDecideCorrection(delegate, laia)).toBe(false);
  });

  it("gives auditors and other tenants nothing", () => {
    expect(canDecideLeave(auditor, laia, [])).toBe(false);
    expect(canDecideCorrection(auditor, laia)).toBe(false);
    const foreign = { ...laia, organizationId: "org-b" };
    expect(canDecideLeave(admin, foreign, [])).toBe(false);
    expect(canDecideCorrection(admin, foreign)).toBe(false);
    expect(canDecideLeave(delegate, foreign, ["pere"])).toBe(false);
  });
});

describe("hasOtherLeaveDecider (LEA-004 sole-approver exception)", () => {
  const caller = "user-marta";
  const member = (
    id: string,
    role: string,
    flags: {
      isManager?: boolean;
      isDelegate?: boolean;
      delegatorRole?: string | null;
    } = {},
  ) => ({
    userId: `user-${id}`,
    role,
    isManager: flags.isManager ?? false,
    isDelegate: flags.isDelegate ?? false,
    delegatorRole:
      flags.delegatorRole === undefined ? "manager" : flags.delegatorRole,
  });

  it("is false for a sole admin with no manager and no delegate", () => {
    expect(hasOtherLeaveDecider(caller, [])).toBe(false);
    expect(
      hasOtherLeaveDecider(caller, [
        member("pere", "manager"),
        member("laia", "employee"),
        member("anna", "auditor"),
        member("x", "no-such-role"),
      ]),
    ).toBe(false);
  });

  it("ignores the caller's own membership", () => {
    expect(
      hasOtherLeaveDecider(caller, [
        member("marta", "admin", { isManager: true, isDelegate: true }),
      ]),
    ).toBe(false);
  });

  it("is true when another organization-wide approver exists", () => {
    expect(hasOtherLeaveDecider(caller, [member("jordi", "admin")])).toBe(true);
  });

  it("counts a reports-scoped approver only as the requester's manager", () => {
    expect(
      hasOtherLeaveDecider(caller, [
        member("pere", "manager", { isManager: true }),
      ]),
    ).toBe(true);
    // A manager link without an approving role decides nothing.
    expect(
      hasOtherLeaveDecider(caller, [
        member("pere", "employee", { isManager: true }),
      ]),
    ).toBe(false);
  });

  it("counts an active delegate whatever their role", () => {
    expect(
      hasOtherLeaveDecider(caller, [
        member("joan", "employee", { isDelegate: true }),
      ]),
    ).toBe(true);
  });

  it("ignores a delegate whose delegating manager no longer approves for others", () => {
    // Same rule as honouredDelegations: an employee-role manager of record,
    // a downgraded manager, or one who can no longer sign in (null).
    for (const delegatorRole of ["employee", "auditor", null]) {
      expect(
        hasOtherLeaveDecider(caller, [
          member("joan", "employee", { isDelegate: true, delegatorRole }),
        ]),
      ).toBe(false);
    }
  });
});

describe("delegation policy (LEA-008)", () => {
  it("lets only roles that approve for others delegate", () => {
    expect(approvesForOthers("admin")).toBe(true);
    expect(approvesForOthers("manager")).toBe(true);
    expect(approvesForOthers("employee")).toBe(false);
    expect(approvesForOthers("auditor")).toBe(false);
    expect(approvesForOthers("unknown-role")).toBe(false);
    expect(approvesForOthers(null)).toBe(false);
  });

  it("honours a delegation only while the delegator still approves for others", () => {
    expect(
      honouredDelegations([
        { managerEmployeeId: "pere", managerRole: "manager" },
        { managerEmployeeId: "marta", managerRole: "admin" },
        // An employee-role user with reports, or a downgraded manager.
        { managerEmployeeId: "laia", managerRole: "employee" },
        { managerEmployeeId: "anna", managerRole: "auditor" },
        // No linked user or membership left.
        { managerEmployeeId: "gone", managerRole: null },
      ]),
    ).toEqual(["pere", "marta"]);
  });
});
