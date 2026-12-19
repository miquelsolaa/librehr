import { describe, it, expect } from "vitest";
import { loadWorkerEnv } from "../src/env.js";

const PROD = {
  NODE_ENV: "production",
  DATABASE_MIGRATION_URL: "postgres://librehr_owner:owner_secret@db/librehr",
  WORKER_DATABASE_URL: "postgres://librehr_worker:worker_secret@db/librehr",
  TIME_CHAIN_KEY: "prod-time-chain-key-9d1c5f3a7e2b6d0c4a8f",
  // 32 bytes of base64; production requires it (webhook signing secrets).
  WEBHOOK_SECRET_KEY: Buffer.alloc(32, 7).toString("base64"),
} as const;

describe("worker env", () => {
  it("applies dev defaults outside production", () => {
    const env = loadWorkerEnv({ NODE_ENV: "development" });
    expect(env.NODE_ENV).toBe("development");
    expect(env.QUEUE_DATABASE_URL).toContain("localhost");
    expect(env.RUNTIME_DATABASE_URL).toBe(env.QUEUE_DATABASE_URL);
    expect(env.SMTP).toEqual({
      host: "localhost",
      port: 1025,
      tls: "none",
      from: "LibreHR <noreply@librehr.local>",
    });
  });

  it("gives pg-boss DATABASE_MIGRATION_URL over DATABASE_URL", () => {
    const env = loadWorkerEnv({
      NODE_ENV: "test",
      DATABASE_URL: "postgres://app@db/librehr",
      DATABASE_MIGRATION_URL: "postgres://owner@db/librehr",
    });
    expect(env.QUEUE_DATABASE_URL).toBe("postgres://owner@db/librehr");
  });

  it("runs job handlers on WORKER_DATABASE_URL, never on the pg-boss URL", () => {
    const env = loadWorkerEnv({
      NODE_ENV: "test",
      DATABASE_MIGRATION_URL: "postgres://owner@db/librehr",
      WORKER_DATABASE_URL: "postgres://librehr_worker@db/librehr",
    });
    expect(env.RUNTIME_DATABASE_URL).toBe(
      "postgres://librehr_worker@db/librehr",
    );
    expect(env.QUEUE_DATABASE_URL).toBe("postgres://owner@db/librehr");
  });

  it("falls back to the pg-boss URL for handlers outside production (D2)", () => {
    const env = loadWorkerEnv({
      NODE_ENV: "development",
      DATABASE_MIGRATION_URL: "postgres://owner@db/librehr",
    });
    expect(env.RUNTIME_DATABASE_URL).toBe("postgres://owner@db/librehr");
  });

  it("fails in production when the database url is missing", () => {
    expect(() => loadWorkerEnv({ NODE_ENV: "production" })).toThrow(
      /DATABASE_URL/,
    );
  });

  it("refuses to start in production without WORKER_DATABASE_URL (D2)", () => {
    expect(() =>
      loadWorkerEnv({
        ...PROD,
        WORKER_DATABASE_URL: undefined,
      }),
    ).toThrow(/WORKER_DATABASE_URL is required.*upgrading/);
  });

  it.each([
    ["the owner role", "postgres://librehr_owner:strong@db/librehr", {}],
    ["the bootstrap superuser", "postgres://postgres:strong@db/librehr", {}],
    [
      "the migration role",
      "postgres://acme_migrator:strong@db/librehr",
      {
        DATABASE_MIGRATION_URL: "postgres://acme_migrator:other@db/librehr",
      },
    ],
    [
      "the pg-boss role",
      "postgres://acme_queue:strong@db/librehr",
      {
        DATABASE_MIGRATION_URL: undefined,
        DATABASE_URL: "postgres://acme_queue:x@db/librehr",
      },
    ],
    [
      "POSTGRES_USER",
      "postgres://acme_root:strong@db/librehr",
      { POSTGRES_USER: "acme_root" },
    ],
  ])(
    "refuses in production a WORKER_DATABASE_URL that connects as %s, without echoing it",
    (_label, url, extra) => {
      let message = "";
      try {
        loadWorkerEnv({ ...PROD, ...extra, WORKER_DATABASE_URL: url });
      } catch (err) {
        message = String(err);
      }
      expect(message).toContain("WORKER_DATABASE_URL");
      expect(message).toContain("librehr_worker");
      expect(message).not.toMatch(/acme_|librehr_owner|strong/);
    },
  );

  it("accepts the production layout: owner for pg-boss, librehr_worker for handlers", () => {
    const env = loadWorkerEnv(PROD);
    expect(env.QUEUE_DATABASE_URL).toBe(PROD.DATABASE_MIGRATION_URL);
    expect(env.RUNTIME_DATABASE_URL).toBe(PROD.WORKER_DATABASE_URL);
  });

  it("fails in production when a value still contains a dev password", () => {
    expect(() =>
      loadWorkerEnv({
        ...PROD,
        WORKER_DATABASE_URL:
          "postgres://librehr_worker:librehr_dev_password@db:5432/librehr",
      }),
    ).toThrow(/WORKER_DATABASE_URL contains a development password/);
  });

  it("does not echo secret values in the error message", () => {
    try {
      loadWorkerEnv({
        ...PROD,
        WORKER_DATABASE_URL: "postgres://u:prod_secret@db/x",
        SMTP_PASS: "smtp_dev_password",
      });
      expect.unreachable();
    } catch (err) {
      expect(String(err)).toContain("SMTP_PASS");
      expect(String(err)).not.toContain("prod_secret");
      expect(String(err)).not.toContain("smtp_dev_password");
    }
  });

  it("rejects an unparseable database url without echoing it", () => {
    // A base64 password containing `/` breaks URL parsing unless URL-encoded.
    let message = "";
    try {
      loadWorkerEnv({
        NODE_ENV: "development",
        DATABASE_MIGRATION_URL: "postgres://librehr_owner:ab/cd+ef=@db/librehr",
      });
    } catch (err) {
      message = String(err);
    }
    expect(message).toContain("DATABASE_MIGRATION_URL");
    expect(message).toContain("URL-encode");
    expect(message).not.toContain("ab/cd");
  });

  it("leaves SMTP unconfigured in production when SMTP_HOST is absent", () => {
    const env = loadWorkerEnv(PROD);
    expect(env.SMTP).toBeNull();
  });

  it("requires STARTTLS by default for a production relay (audit finding 30)", () => {
    const relay = { ...PROD, SMTP_HOST: "smtp.example.invalid" };
    expect(loadWorkerEnv({ ...relay, SMTP_PORT: "587" }).SMTP?.tls).toBe(
      "starttls",
    );
    expect(loadWorkerEnv({ ...relay, SMTP_PORT: "465" }).SMTP?.tls).toBe(
      "implicit",
    );
    expect(loadWorkerEnv({ ...relay, SMTP_TLS: "" }).SMTP?.tls).toBe(
      "starttls",
    );
  });

  it("accepts an explicit SMTP_TLS=none opt-out for a local relay", () => {
    const env = loadWorkerEnv({
      ...PROD,
      SMTP_HOST: "postfix",
      SMTP_PORT: "25",
      SMTP_TLS: "none",
    });
    expect(env.SMTP?.tls).toBe("none");
  });

  it("rejects an unknown SMTP_TLS value, naming the variable only", () => {
    let message = "";
    try {
      loadWorkerEnv({ NODE_ENV: "development", SMTP_TLS: "maybe-tls" });
    } catch (err) {
      message = String(err);
    }
    expect(message).toContain(
      "SMTP_TLS must be one of starttls, implicit, none",
    );
    expect(message).not.toContain("maybe-tls");
  });

  it("requires a real TIME_CHAIN_KEY in production", () => {
    expect(() => loadWorkerEnv({ ...PROD, TIME_CHAIN_KEY: undefined })).toThrow(
      /TIME_CHAIN_KEY/,
    );
    expect(() =>
      loadWorkerEnv({
        ...PROD,
        TIME_CHAIN_KEY: "dev_time_chain_key_must_be_changed_in_production_32",
      }),
    ).toThrow(/TIME_CHAIN_KEY/);
    const env = loadWorkerEnv(PROD);
    expect(env.TIME_CHAIN_KEY).toBe("prod-time-chain-key-9d1c5f3a7e2b6d0c4a8f");
  });

  it("uses the development chain key outside production", () => {
    expect(
      loadWorkerEnv({ NODE_ENV: "test" }).TIME_CHAIN_KEY.length,
    ).toBeGreaterThanOrEqual(32);
  });

  describe("scheduler (issue #115)", () => {
    it("is enabled by default with a 15-minute UTC tick, 30 minutes of grace and every job but accrual", () => {
      expect(loadWorkerEnv({ NODE_ENV: "test" }).SCHEDULER).toEqual({
        enabled: true,
        tickCron: "*/15 * * * *",
        graceMinutes: 30,
        jobs: ["time.close-day", "audit.verify-chain", "retention.enforce"],
      });
    });

    it("reads the flag, cron, grace and job list", () => {
      const env = loadWorkerEnv({
        NODE_ENV: "test",
        SCHEDULER_ENABLED: "false",
        SCHEDULER_TICK_CRON: " 5,35 * * * * ",
        SCHEDULER_GRACE_MINUTES: "90",
        SCHEDULER_JOBS: "leave.accrue, time.close-day,leave.accrue",
      });
      expect(env.SCHEDULER).toEqual({
        enabled: false,
        tickCron: "5,35 * * * *",
        graceMinutes: 90,
        jobs: ["leave.accrue", "time.close-day"],
      });
    });

    it("treats empty values as the defaults", () => {
      const env = loadWorkerEnv({
        NODE_ENV: "test",
        SCHEDULER_ENABLED: "",
        SCHEDULER_GRACE_MINUTES: "",
      });
      expect(env.SCHEDULER).toMatchObject({ enabled: true, graceMinutes: 30 });
    });

    it("treats an empty job list as the defaults, leaving accrual opt-in", () => {
      const { jobs } = loadWorkerEnv({
        NODE_ENV: "test",
        SCHEDULER_JOBS: "",
      }).SCHEDULER;
      expect(jobs).toEqual([
        "time.close-day",
        "audit.verify-chain",
        "retention.enforce",
      ]);
      expect(jobs).not.toContain("leave.accrue");
    });

    it("schedules accrual only when listed explicitly", () => {
      expect(
        loadWorkerEnv({
          NODE_ENV: "test",
          SCHEDULER_JOBS:
            "time.close-day,audit.verify-chain,retention.enforce,leave.accrue",
        }).SCHEDULER.jobs,
      ).toContain("leave.accrue");
    });

    it.each([
      ["SCHEDULER_ENABLED", "yes"],
      ["SCHEDULER_TICK_CRON", "every 15 minutes"],
      ["SCHEDULER_TICK_CRON", "*/15 * * *"],
      ["SCHEDULER_GRACE_MINUTES", "-1"],
      ["SCHEDULER_GRACE_MINUTES", "721"],
      ["SCHEDULER_JOBS", "leave.accrue,email.send"],
      ["SCHEDULER_JOBS", " , "],
    ])("rejects %s=%s", (key, value) => {
      expect(() => loadWorkerEnv({ NODE_ENV: "test", [key]: value })).toThrow();
    });
  });

  describe("background time exports (TIM-006)", () => {
    it("keeps files 7 days and caps them at 100 MB", () => {
      expect(loadWorkerEnv({ NODE_ENV: "test" }).TIME_EXPORT).toEqual({
        fileTtlHours: 168,
        maxFileBytes: 100 * 1024 * 1024,
      });
    });

    it("reads the TTL and size cap; empty values are the defaults", () => {
      expect(
        loadWorkerEnv({
          NODE_ENV: "test",
          TIME_EXPORT_FILE_TTL_HOURS: "24",
          TIME_EXPORT_MAX_FILE_MB: "",
        }).TIME_EXPORT,
      ).toEqual({
        fileTtlHours: 24,
        maxFileBytes: 100 * 1024 * 1024,
      });
    });

    it.each([
      ["TIME_EXPORT_FILE_TTL_HOURS", "0"],
      ["TIME_EXPORT_FILE_TTL_HOURS", "721"],
      ["TIME_EXPORT_FILE_TTL_HOURS", "1.5"],
      ["TIME_EXPORT_MAX_FILE_MB", "0"],
      ["TIME_EXPORT_MAX_FILE_MB", "lots"],
    ])("rejects %s=%s", (key, value) => {
      expect(() => loadWorkerEnv({ NODE_ENV: "test", [key]: value })).toThrow();
    });
  });

  describe("retention enforcement switch (ADM-005)", () => {
    it("is off by default and when empty", () => {
      expect(
        loadWorkerEnv({ NODE_ENV: "test" }).RETENTION_ENFORCEMENT_ENABLED,
      ).toBe(false);
      expect(
        loadWorkerEnv({ NODE_ENV: "test", RETENTION_ENFORCEMENT_ENABLED: "" })
          .RETENTION_ENFORCEMENT_ENABLED,
      ).toBe(false);
    });

    it("is on only for the literal true", () => {
      expect(
        loadWorkerEnv({
          NODE_ENV: "test",
          RETENTION_ENFORCEMENT_ENABLED: "true",
        }).RETENTION_ENFORCEMENT_ENABLED,
      ).toBe(true);
      expect(() =>
        loadWorkerEnv({ NODE_ENV: "test", RETENTION_ENFORCEMENT_ENABLED: "1" }),
      ).toThrow();
    });
  });
});
