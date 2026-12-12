import { describe, expect, it } from "vitest";
import {
  CreateInvitationRequestSchema,
  ROLE_PERMISSIONS,
  isDeviceRole,
  roleHasEmployeeRecord,
} from "@librehr/contracts";
import { deviceRoleAllows } from "../src/middleware/device-role.js";
import { approvesForOthers } from "../src/policies/approvals.js";

// TIM-010, ADR 0005: what a kiosk device session may reach, and what the
// role must never count as.
describe("kiosk device role", () => {
  it("is the only device role and holds only time.kiosk", () => {
    expect(isDeviceRole("kiosk")).toBe(true);
    for (const role of ["admin", "manager", "employee", "auditor", null]) {
      expect(isDeviceRole(role)).toBe(false);
    }
    expect(ROLE_PERMISSIONS["kiosk"]?.map((p) => p.permission)).toEqual([
      "time.kiosk",
    ]);
    // Existing installs run the kiosk from an admin session.
    expect(
      ROLE_PERMISSIONS["admin"]?.some((p) => p.permission === "time.kiosk"),
    ).toBe(true);
  });

  it("reaches the kiosk punch, its own identity and sign-in only", () => {
    expect(deviceRoleAllows("POST", "/v1/time/kiosk/clock")).toBe(true);
    expect(deviceRoleAllows("GET", "/v1/me")).toBe(true);
    expect(deviceRoleAllows("POST", "/v1/auth/sign-out")).toBe(true);
    expect(deviceRoleAllows("POST", "/v1/auth/sign-in")).toBe(true);
    expect(deviceRoleAllows("GET", "/healthz")).toBe(true);
    for (const [method, path] of [
      ["GET", "/v1/time/kiosk/clock"],
      ["POST", "/v1/me/email"],
      ["GET", "/v1/employees"],
      ["GET", "/v1/org"],
      ["POST", "/v1/tokens"],
      ["GET", "/v1/tokens"],
      ["POST", "/v1/time/clock"],
      ["POST", "/v1/invitations"],
      ["GET", "/v1/invitations/abc/extra"],
      ["GET", "/v1/authority"],
      ["GET", "/v1/anything/new"],
    ] as const) {
      expect(deviceRoleAllows(method, path), `${method} ${path}`).toBe(false);
    }
  });

  it("is not an approver for the sole-approver exception (LEA-004)", () => {
    expect(approvesForOthers("kiosk")).toBe(false);
  });

  it("is invited like an auditor: an end date and no employee record", () => {
    expect(roleHasEmployeeRecord("kiosk")).toBe(false);
    expect(roleHasEmployeeRecord("auditor")).toBe(false);
    expect(roleHasEmployeeRecord("employee")).toBe(true);
    const base = { email: "tablet@fixture.invalid", role: "kiosk" };
    expect(CreateInvitationRequestSchema.safeParse(base).success).toBe(false);
    expect(
      CreateInvitationRequestSchema.safeParse({
        ...base,
        accessUntil: "2030-01-31",
      }).success,
    ).toBe(true);
    expect(
      CreateInvitationRequestSchema.safeParse({
        ...base,
        accessUntil: "2030-01-31",
        departmentId: "3f0c2d9e-1b7a-4c1e-9d55-0a1b2c3d4e5f",
      }).success,
    ).toBe(false);
  });
});
