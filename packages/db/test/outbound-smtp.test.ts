import { describe, expect, it } from "vitest";
import {
  resolveSmtpTlsMode,
  smtpTransportOptions,
  SMTP_TIMEOUTS,
} from "../src/outbound/smtp.js";

describe("SMTP transport settings", () => {
  it("requires STARTTLS by default in production, except on the SMTPS port", () => {
    expect(resolveSmtpTlsMode({ port: 587, production: true })).toBe(
      "starttls",
    );
    expect(resolveSmtpTlsMode({ port: 25, production: true })).toBe("starttls");
    expect(resolveSmtpTlsMode({ port: 465, production: true })).toBe(
      "implicit",
    );
    expect(resolveSmtpTlsMode({ port: 1025, production: false })).toBe("none");
  });

  it("lets an explicit SMTP_TLS win, including the local-relay opt-out", () => {
    expect(
      resolveSmtpTlsMode({ explicit: "none", port: 25, production: true }),
    ).toBe("none");
    expect(
      resolveSmtpTlsMode({
        explicit: "starttls",
        port: 1025,
        production: false,
      }),
    ).toBe("starttls");
  });

  it("maps each mode to nodemailer options with TLS 1.2+ and short timeouts", () => {
    const base = { host: "relay.example.invalid", port: 587 };
    expect(smtpTransportOptions({ ...base, tls: "starttls" })).toMatchObject({
      secure: false,
      requireTLS: true,
      tls: { minVersion: "TLSv1.2" },
      ...SMTP_TIMEOUTS,
    });
    expect(smtpTransportOptions({ ...base, tls: "implicit" })).toMatchObject({
      secure: true,
      requireTLS: false,
    });
    expect(smtpTransportOptions({ ...base, tls: "none" })).toMatchObject({
      secure: false,
      requireTLS: false,
    });
    expect(SMTP_TIMEOUTS.socketTimeout).toBeLessThanOrEqual(60_000);
  });

  it("sends credentials only when both user and password are set", () => {
    const base = { host: "h", port: 587, tls: "starttls" as const };
    expect(smtpTransportOptions({ ...base, user: "u" }).auth).toBeUndefined();
    expect(
      smtpTransportOptions({ ...base, user: "u", pass: "p" }).auth,
    ).toEqual({ user: "u", pass: "p" });
  });
});
