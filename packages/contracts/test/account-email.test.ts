import { describe, expect, it } from "vitest";
import {
  AccountEmailSchema,
  PasswordResetRequestSchema,
  SetupWizardRequestSchema,
  SignInRequestSchema,
} from "../src/index.js";

// AUTH-001 (finding 51): login addresses are compared in lower case.
describe("account email normalisation", () => {
  it("trims and lower-cases", () => {
    expect(AccountEmailSchema.parse("  Ana.Garcia@Empresa.ES ")).toBe(
      "ana.garcia@empresa.es",
    );
  });

  it("still rejects what is not an address", () => {
    expect(AccountEmailSchema.safeParse("not an email").success).toBe(false);
    expect(AccountEmailSchema.safeParse("   ").success).toBe(false);
  });

  it("normalises sign-in, password reset and setup", () => {
    expect(
      SignInRequestSchema.parse({ email: "A@B.CO", password: "12345678" })
        .email,
    ).toBe("a@b.co");
    expect(PasswordResetRequestSchema.parse({ email: "A@B.CO" }).email).toBe(
      "a@b.co",
    );
    const setup = SetupWizardRequestSchema.shape.adminEmail;
    expect(setup.parse(" Admin@Empresa.ES")).toBe("admin@empresa.es");
  });
});
