import { describe, expect, it, vi } from "vitest";
import {
  DEV_PASSWORD,
  classifyLoginError,
  devPasswordCheck,
  devPasswordUrl,
  probeDevPasswordLogins,
} from "../src/dev-password-probe.js";

const DATABASE_URL =
  "postgres://librehr_app:configured-secret@db.internal:6543/librehr?sslmode=require";

const pgError = (code: string) =>
  Object.assign(new Error("password authentication failed"), { code });

// sec-db finding 6 (D12): doctor flags a production role that still accepts
// the development password set by migration 0015 or the dev compose file.
describe("development password probe", () => {
  it("targets the configured server with the role and dev password swapped in", () => {
    const url = new URL(devPasswordUrl(DATABASE_URL, "librehr_owner"));
    expect(url.username).toBe("librehr_owner");
    expect(decodeURIComponent(url.password)).toBe(DEV_PASSWORD);
    expect(url.host).toBe("db.internal:6543");
    expect(url.pathname).toBe("/librehr");
    expect(url.searchParams.get("sslmode")).toBe("require");
    expect(url.toString()).not.toContain("configured-secret");
  });

  it("reports a successful dev-password login as a failure", async () => {
    const login = vi.fn(async (url: string) => {
      if (new URL(url).username === "librehr_app") return;
      throw pgError("28P01");
    });
    const probes = await probeDevPasswordLogins(DATABASE_URL, login);
    expect(login).toHaveBeenCalledTimes(3);
    expect(probes).toEqual([
      { role: "librehr_app", outcome: "accepted" },
      { role: "librehr_owner", outcome: "rejected" },
      { role: "librehr_worker", outcome: "rejected" },
    ]);
    const check = devPasswordCheck(probes);
    expect(check.status).toBe("fail");
    expect(check.message).toContain("librehr_app");
    expect(check.message).not.toContain(DEV_PASSWORD);
    expect(check.message).not.toContain("configured-secret");
  });

  it("passes when the server refuses every dev-password login", async () => {
    const probes = await probeDevPasswordLogins(DATABASE_URL, async (url) => {
      // pg_hba.conf rejection for one role, wrong password for the other.
      throw pgError(
        new URL(url).username === "librehr_app" ? "28000" : "28P01",
      );
    });
    expect(devPasswordCheck(probes).status).toBe("pass");
  });

  it("warns when it cannot decide (server unreachable)", async () => {
    const probes = await probeDevPasswordLogins(DATABASE_URL, async () => {
      throw Object.assign(new Error("connect ECONNREFUSED"), {
        code: "ECONNREFUSED",
      });
    });
    expect(probes.map((p) => p.outcome)).toEqual([
      "unknown",
      "unknown",
      "unknown",
    ]);
    expect(devPasswordCheck(probes).status).toBe("warn");
  });

  it("flags a worker role that still accepts the dev password", async () => {
    const probes = await probeDevPasswordLogins(DATABASE_URL, async (url) => {
      if (new URL(url).username === "librehr_worker") return;
      throw pgError("28P01");
    });
    const check = devPasswordCheck(probes);
    expect(check.status).toBe("fail");
    expect(check.message).toContain("librehr_worker");
  });

  it("fails even if another role could not be checked", () => {
    expect(
      devPasswordCheck([
        { role: "librehr_app", outcome: "unknown" },
        { role: "librehr_owner", outcome: "accepted" },
      ]).status,
    ).toBe("fail");
  });

  it("only treats authentication SQLSTATEs as a refusal", () => {
    expect(classifyLoginError(pgError("28P01"))).toBe("rejected");
    expect(classifyLoginError(pgError("28000"))).toBe("rejected");
    expect(classifyLoginError(pgError("57P03"))).toBe("unknown");
    expect(classifyLoginError("boom")).toBe("unknown");
    expect(classifyLoginError(null)).toBe("unknown");
  });
});
