import { describe, expect, it } from "vitest";
import { twoFactorEnrolmentAllows } from "../src/middleware/two-factor-enforcement.js";
import { enrolmentRequired } from "../src/lib/two-factor-enforcement.js";

// AUTH-003: what a member who still has to enrol 2FA may reach, and who has to.
describe("organization 2FA enforcement", () => {
  it("leaves enrolment, sign-out and sign-in reachable", () => {
    for (const [method, path] of [
      ["GET", "/v1/me"],
      ["HEAD", "/v1/me"],
      ["POST", "/v1/auth/2fa/setup"],
      ["POST", "/v1/auth/2fa/enable"],
      ["POST", "/v1/auth/2fa/verify"],
      ["POST", "/v1/auth/sign-out"],
      ["POST", "/v1/auth/sign-in"],
      ["GET", "/v1/auth/sessions"],
      ["DELETE", "/v1/auth/sessions/abc"],
      ["GET", "/v1/sso/login"],
      ["POST", "/v1/invitations/accept"],
      ["GET", "/v1/invitations/abc"],
      ["GET", "/healthz"],
    ] as const) {
      expect(twoFactorEnrolmentAllows(method, path), `${method} ${path}`).toBe(
        true,
      );
    }
  });

  it("closes everything else, including routes added later", () => {
    for (const [method, path] of [
      ["PATCH", "/v1/me"],
      ["POST", "/v1/me/login-email"],
      ["GET", "/v1/employees"],
      ["GET", "/v1/org"],
      ["POST", "/v1/tokens"],
      ["GET", "/v1/tokens"],
      ["GET", "/v1/settings/security"],
      ["PATCH", "/v1/settings/security"],
      ["POST", "/v1/time/clock"],
      ["POST", "/v1/invitations"],
      ["GET", "/v1/authority"],
      ["GET", "/v1/anything/new"],
    ] as const) {
      expect(twoFactorEnrolmentAllows(method, path), `${method} ${path}`).toBe(
        false,
      );
    }
  });

  it("requires enrolment only when the organization asks and the account has none", () => {
    const base = { role: "employee", requireTwoFactor: true };
    expect(enrolmentRequired({ ...base, twoFactorEnabled: false })).toBe(true);
    expect(enrolmentRequired({ ...base, twoFactorEnabled: true })).toBe(false);
    expect(
      enrolmentRequired({
        ...base,
        requireTwoFactor: false,
        twoFactorEnabled: false,
      }),
    ).toBe(false);
    for (const role of ["admin", "hr_admin", "manager", "auditor"]) {
      expect(
        enrolmentRequired({ ...base, role, twoFactorEnabled: false }),
        role,
      ).toBe(true);
    }
  });

  it("exempts kiosk device accounts (ADR 0005)", () => {
    expect(
      enrolmentRequired({
        role: "kiosk",
        requireTwoFactor: true,
        twoFactorEnabled: false,
      }),
    ).toBe(false);
  });
});
