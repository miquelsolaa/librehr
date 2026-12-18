import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect } from "vitest";
import { loadEnv } from "../src/env.js";

// Values are generated for the test only; they are not dev defaults.
const strongProdEnv = {
  NODE_ENV: "production",
  MALWARE_SCAN_UNSCANNED_ACK: "true",
  DATABASE_URL: "postgres://librehr_app:Zq8vT2mN4rK7pL1x@db:5432/librehr",
  DATABASE_MIGRATION_URL:
    "postgres://librehr_owner:Hc3wY9bF6jD2sQ5u@db:5432/librehr",
  BETTER_AUTH_SECRET: "prod-auth-secret-7f3a9c1e5b2d8f4a6c0e9b7d",
  BETTER_AUTH_URL: "https://api.example.test",
  APP_URL: "https://hr.example.test",
  ENVELOPE_MASTER_KEY: "q3nJ0m5r8VtZ2yB6cF9hK1pW4sX7uA0dE3gH6jL9nQ8=",
  SESSION_SECRET: "prod-session-secret-4e8b2a6f0c9d3e7a1b5f",
  TIME_CHAIN_KEY: "prod-time-chain-key-9d1c5f3a7e2b6d0c4a8f",
  WEBHOOK_SECRET_KEY: "Wm9xNVJ0Y0Z3a0h5UDJ2TjhzTDFkRzR6QjdtSzBqWDM=",
};

function errorMessage(fn: () => unknown): string {
  try {
    fn();
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
  throw new Error("expected loadEnv to throw");
}

describe("loadEnv (DOC-004, AUTH-001)", () => {
  it("keeps dev defaults outside production", () => {
    const env = loadEnv({ NODE_ENV: "development" });
    expect(env.BETTER_AUTH_SECRET.length).toBeGreaterThanOrEqual(32);
    expect(env.SESSION_SECRET.length).toBeGreaterThanOrEqual(32);
    expect(env.TIME_CHAIN_KEY.length).toBeGreaterThanOrEqual(32);
    expect(env.DATABASE_URL).toContain("librehr");
  });

  it("defaults TRUST_PROXY to 0 and validates it as a small hop count", () => {
    expect(loadEnv({ NODE_ENV: "development" }).TRUST_PROXY).toBe(0);
    expect(
      loadEnv({ NODE_ENV: "development", TRUST_PROXY: "" }).TRUST_PROXY,
    ).toBe(0);
    expect(
      loadEnv({ NODE_ENV: "development", TRUST_PROXY: "1" }).TRUST_PROXY,
    ).toBe(1);
    expect(errorMessage(() => loadEnv({ TRUST_PROXY: "-1" }))).toContain(
      "TRUST_PROXY",
    );
    expect(errorMessage(() => loadEnv({ TRUST_PROXY: "many" }))).toContain(
      "TRUST_PROXY",
    );
  });

  it("defaults the API-wide ceiling and accepts 0 to turn it off", () => {
    const dev = loadEnv({ NODE_ENV: "development" });
    expect(dev.API_RATE_LIMIT_USER_PER_MIN).toBe(600);
    expect(dev.API_RATE_LIMIT_IP_PER_MIN).toBe(300);
    const off = loadEnv({
      NODE_ENV: "development",
      API_RATE_LIMIT_USER_PER_MIN: "0",
      API_RATE_LIMIT_IP_PER_MIN: "",
    });
    expect(off.API_RATE_LIMIT_USER_PER_MIN).toBe(0);
    expect(off.API_RATE_LIMIT_IP_PER_MIN).toBe(300);
    expect(
      errorMessage(() => loadEnv({ API_RATE_LIMIT_IP_PER_MIN: "-5" })),
    ).toContain("API_RATE_LIMIT_IP_PER_MIN");
    expect(
      errorMessage(() => loadEnv({ API_RATE_LIMIT_USER_PER_MIN: "lots" })),
    ).toContain("API_RATE_LIMIT_USER_PER_MIN");
  });

  it("defaults the report suppression threshold to 5 and rejects nonsense", () => {
    expect(loadEnv({ NODE_ENV: "development" }).REPORT_MIN_GROUP_SIZE).toBe(5);
    expect(
      loadEnv({ NODE_ENV: "development", REPORT_MIN_GROUP_SIZE: "10" })
        .REPORT_MIN_GROUP_SIZE,
    ).toBe(10);
    expect(
      errorMessage(() => loadEnv({ REPORT_MIN_GROUP_SIZE: "0" })),
    ).toContain("REPORT_MIN_GROUP_SIZE");
  });

  it("defaults the database pool to 20 connections and rejects nonsense", () => {
    expect(loadEnv({ NODE_ENV: "development" }).DATABASE_POOL_MAX).toBe(20);
    expect(
      loadEnv({ NODE_ENV: "development", DATABASE_POOL_MAX: "" })
        .DATABASE_POOL_MAX,
    ).toBe(20);
    expect(
      loadEnv({ NODE_ENV: "development", DATABASE_POOL_MAX: "40" })
        .DATABASE_POOL_MAX,
    ).toBe(40);
    for (const bad of ["0", "-1", "2.5", "many", "501"]) {
      expect(
        errorMessage(() => loadEnv({ DATABASE_POOL_MAX: bad })),
        bad,
      ).toContain("DATABASE_POOL_MAX");
    }
  });

  it("accepts strong, explicit values in production", () => {
    const env = loadEnv(strongProdEnv);
    expect(env.NODE_ENV).toBe("production");
    expect(env.SESSION_SECRET).toBe(strongProdEnv.SESSION_SECRET);
    expect(env.TIME_CHAIN_KEY).toBe(strongProdEnv.TIME_CHAIN_KEY);
  });

  it("rejects production when every secret falls back to a dev default", () => {
    const msg = errorMessage(() => loadEnv({ NODE_ENV: "production" }));
    for (const key of [
      "BETTER_AUTH_SECRET",
      "ENVELOPE_MASTER_KEY",
      "SESSION_SECRET",
      "TIME_CHAIN_KEY",
      "WEBHOOK_SECRET_KEY",
      "DATABASE_URL",
      "DATABASE_MIGRATION_URL",
    ]) {
      expect(msg).toContain(key);
    }
  });

  // ADM-006: the worker holds WEBHOOK_SECRET_KEY, so it must be a key of its
  // own, never the instance envelope key.
  it("requires a separate 32-byte WEBHOOK_SECRET_KEY", () => {
    const env = loadEnv(strongProdEnv);
    expect(env.WEBHOOK_SECRET_KEY).toBe(strongProdEnv.WEBHOOK_SECRET_KEY);
    expect(
      errorMessage(() =>
        loadEnv({
          ...strongProdEnv,
          WEBHOOK_SECRET_KEY: strongProdEnv.ENVELOPE_MASTER_KEY,
        }),
      ),
    ).toContain("WEBHOOK_SECRET_KEY: must differ from ENVELOPE_MASTER_KEY");
    const malformed = "a passphrase that is long enough to pass 32";
    for (const NODE_ENV of ["production", "development"]) {
      const msg = errorMessage(() =>
        loadEnv({ ...strongProdEnv, NODE_ENV, WEBHOOK_SECRET_KEY: malformed }),
      );
      expect(msg).toContain("WEBHOOK_SECRET_KEY: must be base64 of exactly 32");
      expect(msg).not.toContain(malformed);
    }
  });

  it("rejects explicitly provided dev defaults in production", () => {
    const dev = loadEnv({ NODE_ENV: "development" });
    const msg = errorMessage(() =>
      loadEnv({
        ...strongProdEnv,
        BETTER_AUTH_SECRET: dev.BETTER_AUTH_SECRET,
        ENVELOPE_MASTER_KEY: dev.ENVELOPE_MASTER_KEY,
      }),
    );
    expect(msg).toContain("BETTER_AUTH_SECRET");
    expect(msg).toContain("ENVELOPE_MASTER_KEY");
    // Never echo secret values back in the error.
    expect(msg).not.toContain(dev.BETTER_AUTH_SECRET);
    expect(msg).not.toContain(dev.ENVELOPE_MASTER_KEY);
  });

  it("rejects database URLs with a dev password in production", () => {
    const msg = errorMessage(() =>
      loadEnv({
        ...strongProdEnv,
        DATABASE_URL: "postgres://librehr_app:my_dev_password@db:5432/librehr",
      }),
    );
    expect(msg).toContain("DATABASE_URL");
    expect(msg).not.toContain("my_dev_password");
  });

  it("reads STORAGE_LOCAL_DIR and defaults to the local storage driver", () => {
    const dev = loadEnv({ NODE_ENV: "development" });
    expect(dev.STORAGE_DRIVER).toBe("local");
    expect(dev.STORAGE_LOCAL_DIR).toBe("./data/storage");
    expect(
      loadEnv({ NODE_ENV: "development", STORAGE_LOCAL_DIR: "" })
        .STORAGE_LOCAL_DIR,
    ).toBe("./data/storage");
    const prod = loadEnv({
      ...strongProdEnv,
      STORAGE_DRIVER: "local",
      STORAGE_LOCAL_DIR: "/data/storage",
    });
    expect(prod.STORAGE_LOCAL_DIR).toBe("/data/storage");
    expect(prod.STORAGE_S3).toBeUndefined();
    expect(
      errorMessage(() => loadEnv({ ...strongProdEnv, STORAGE_DRIVER: "gcs" })),
    ).toContain("STORAGE_DRIVER");
  });

  describe("S3 storage driver (DOC-004)", () => {
    const s3Env = {
      ...strongProdEnv,
      STORAGE_DRIVER: "s3",
      STORAGE_S3_ENDPOINT: "http://minio:9000",
      STORAGE_S3_BUCKET: "librehr-docs",
      STORAGE_S3_ACCESS_KEY_ID: "librehr-test-access",
      STORAGE_S3_SECRET_ACCESS_KEY: "librehr-test-secret-value",
    };

    it("builds the S3 settings with path-style and a default region", () => {
      expect(loadEnv(s3Env).STORAGE_S3).toEqual({
        endpoint: "http://minio:9000",
        region: "us-east-1",
        bucket: "librehr-docs",
        accessKeyId: "librehr-test-access",
        secretAccessKey: "librehr-test-secret-value",
        forcePathStyle: true,
      });
      const hosted = loadEnv({
        ...s3Env,
        STORAGE_S3_REGION: "eu-south-2",
        STORAGE_S3_FORCE_PATH_STYLE: "false",
      }).STORAGE_S3;
      expect(hosted).toMatchObject({
        region: "eu-south-2",
        forcePathStyle: false,
      });
    });

    it("requires every connection setting without echoing values", () => {
      for (const key of [
        "STORAGE_S3_ENDPOINT",
        "STORAGE_S3_BUCKET",
        "STORAGE_S3_ACCESS_KEY_ID",
        "STORAGE_S3_SECRET_ACCESS_KEY",
      ] as const) {
        const msg = errorMessage(() => loadEnv({ ...s3Env, [key]: "" }));
        expect(msg).toContain(key);
        expect(msg).not.toContain("librehr-test-secret-value");
      }
    });

    it("refuses an endpoint that is not an http(s) URL", () => {
      expect(
        errorMessage(() =>
          loadEnv({ ...s3Env, STORAGE_S3_ENDPOINT: "ftp://minio:21" }),
        ),
      ).toContain("STORAGE_S3_ENDPOINT");
    });

    it("reads the secret key from STORAGE_S3_SECRET_ACCESS_KEY_FILE", () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "librehr-s3-env-"));
      const file = path.join(dir, "s3-secret");
      fs.writeFileSync(file, "librehr-secret-from-file\n");
      try {
        const env = loadEnv({
          ...s3Env,
          STORAGE_S3_SECRET_ACCESS_KEY: "",
          STORAGE_S3_SECRET_ACCESS_KEY_FILE: file,
        });
        expect(env.STORAGE_S3?.secretAccessKey).toBe(
          "librehr-secret-from-file",
        );
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });
  });

  describe("malware scan (DOC-004)", () => {
    it("is off by default", () => {
      const env = loadEnv(strongProdEnv);
      expect(env.MALWARE_SCANNER).toBe("none");
      expect(env.CLAMAV).toBeUndefined();
    });

    it("builds the ClamAV settings with defaults", () => {
      const env = loadEnv({
        ...strongProdEnv,
        MALWARE_SCANNER: "clamav",
        CLAMAV_HOST: "clamav",
      });
      expect(env.CLAMAV).toEqual({
        host: "clamav",
        port: 3310,
        timeoutMs: 30_000,
      });
      expect(
        loadEnv({
          ...strongProdEnv,
          MALWARE_SCANNER: "clamav",
          CLAMAV_HOST: "scanner.internal",
          CLAMAV_PORT: "3311",
          CLAMAV_TIMEOUT_MS: "5000",
        }).CLAMAV,
      ).toEqual({ host: "scanner.internal", port: 3311, timeoutMs: 5000 });
    });

    it("requires CLAMAV_HOST and refuses unknown scanners", () => {
      expect(
        errorMessage(() =>
          loadEnv({ ...strongProdEnv, MALWARE_SCANNER: "clamav" }),
        ),
      ).toContain("CLAMAV_HOST");
      expect(
        errorMessage(() =>
          loadEnv({ ...strongProdEnv, MALWARE_SCANNER: "other" }),
        ),
      ).toContain("MALWARE_SCANNER");
      expect(
        errorMessage(() =>
          loadEnv({
            ...strongProdEnv,
            MALWARE_SCANNER: "clamav",
            CLAMAV_HOST: "clamav",
            CLAMAV_TIMEOUT_MS: "0",
          }),
        ),
      ).toContain("CLAMAV_TIMEOUT_MS");
    });
  });

  it("keeps private webhook targets off by default", () => {
    const env = loadEnv(strongProdEnv);
    expect(env.WEBHOOKS_ALLOW_PRIVATE).toBe(false);
    expect(env.CORS_ORIGINS).toEqual([]);
  });

  it("ignores the retired SSO_ENABLED setting (AUTH-004)", () => {
    for (const value of ["true", "false", "anything"]) {
      const env = loadEnv({ ...strongProdEnv, SSO_ENABLED: value });
      expect(env).not.toHaveProperty("SSO_ENABLED");
    }
  });

  it("parses APP_URL and comma-separated CORS_ORIGINS as origins", () => {
    const env = loadEnv({
      ...strongProdEnv,
      APP_URL: "https://hr.example.com/",
      CORS_ORIGINS: " https://a.example.com, https://b.example.com:8443 ,",
    });
    expect(env.APP_URL).toBe("https://hr.example.com");
    expect(env.CORS_ORIGINS).toEqual([
      "https://a.example.com",
      "https://b.example.com:8443",
    ]);
  });

  it("rejects CORS_ORIGINS entries that are not origins", () => {
    for (const bad of ["*", "hr.example.com", "https://hr.example.com/app"]) {
      const msg = errorMessage(() =>
        loadEnv({ ...strongProdEnv, CORS_ORIGINS: bad }),
      );
      expect(msg).toContain("CORS_ORIGINS");
    }
  });

  it("refuses WEBHOOKS_ALLOW_PRIVATE in production only", () => {
    const msg = errorMessage(() =>
      loadEnv({ ...strongProdEnv, WEBHOOKS_ALLOW_PRIVATE: "true" }),
    );
    expect(msg).toContain("WEBHOOKS_ALLOW_PRIVATE");
    expect(
      loadEnv({ NODE_ENV: "development", WEBHOOKS_ALLOW_PRIVATE: "true" })
        .WEBHOOKS_ALLOW_PRIVATE,
    ).toBe(true);
  });

  it("reads the licence key and refuses a public-key override in production (LIC-002)", () => {
    expect(loadEnv(strongProdEnv).LIBREHR_LICENSE_KEY).toBeUndefined();
    expect(
      loadEnv({ ...strongProdEnv, LIBREHR_LICENSE_KEY: "abc.def" })
        .LIBREHR_LICENSE_KEY,
    ).toBe("abc.def");
    const pem = "-----BEGIN PUBLIC KEY-----dev-----END PUBLIC KEY-----";
    const msg = errorMessage(() =>
      loadEnv({ ...strongProdEnv, LIBREHR_LICENSE_PUBLIC_KEY: pem }),
    );
    expect(msg).toContain("LIBREHR_LICENSE_PUBLIC_KEY");
    expect(msg).not.toContain(pem);
    expect(
      loadEnv({ NODE_ENV: "development", LIBREHR_LICENSE_PUBLIC_KEY: pem })
        .LIBREHR_LICENSE_PUBLIC_KEY,
    ).toBe(pem);
  });

  it("rejects a DATABASE_URL that connects as the owner role in production", () => {
    const msg = errorMessage(() =>
      loadEnv({
        ...strongProdEnv,
        DATABASE_URL:
          "postgres://librehr_owner:Zq8vT2mN4rK7pL1x@db:5432/librehr",
      }),
    );
    expect(msg).toContain("DATABASE_URL");
    expect(msg).toContain("librehr_app");
    expect(msg).not.toContain("Zq8vT2mN4rK7pL1x");
  });

  it("rejects a DATABASE_URL that connects as the bootstrap superuser in production", () => {
    for (const [user, extra] of [
      ["postgres", {}],
      ["custom_admin", { POSTGRES_USER: "custom_admin" }],
    ] as const) {
      const msg = errorMessage(() =>
        loadEnv({
          ...strongProdEnv,
          ...extra,
          DATABASE_URL: `postgres://${user}:Zq8vT2mN4rK7pL1x@db:5432/librehr`,
        }),
      );
      expect(msg).toContain("DATABASE_URL");
      expect(msg).not.toContain("Zq8vT2mN4rK7pL1x");
      expect(msg).not.toContain(`${user}:`);
    }
  });

  it("rejects localhost APP_URL and BETTER_AUTH_URL in production", () => {
    const { APP_URL: _a, BETTER_AUTH_URL: _b, ...withoutUrls } = strongProdEnv;
    const msg = errorMessage(() => loadEnv(withoutUrls));
    expect(msg).toContain("APP_URL");
    expect(msg).toContain("BETTER_AUTH_URL");
    const explicit = errorMessage(() =>
      loadEnv({ ...strongProdEnv, APP_URL: "http://127.0.0.1:3000" }),
    );
    expect(explicit).toContain("APP_URL");
  });

  it("rejects an unparseable DATABASE_URL without echoing it", () => {
    // A base64 password with `/` breaks URL parsing unless it is URL-encoded.
    const badUrl = "postgres://librehr_app:ab/cd+ef=@db:5432/librehr";
    const msg = errorMessage(() =>
      loadEnv({ NODE_ENV: "development", DATABASE_URL: badUrl }),
    );
    expect(msg).toContain("DATABASE_URL");
    expect(msg).toContain("URL-encode");
    expect(msg).not.toContain("ab/cd");
    // The same password URL-encoded is accepted.
    const ok = loadEnv({
      NODE_ENV: "development",
      DATABASE_URL: "postgres://librehr_app:ab%2Fcd%2Bef%3D@db:5432/librehr",
    });
    expect(ok.DATABASE_URL).toContain("db:5432");
  });

  it("refuses production without a malware scanner unless unscanned uploads are acknowledged (SEC-3)", () => {
    const { MALWARE_SCAN_UNSCANNED_ACK: _ack, ...withoutAck } = strongProdEnv;
    const msg = errorMessage(() => loadEnv(withoutAck));
    expect(msg).toContain("MALWARE_SCAN_UNSCANNED_ACK");
    // Outside production the scan stays off by default.
    expect(() =>
      loadEnv({ ...withoutAck, NODE_ENV: "development" }),
    ).not.toThrow();
    // ClamAV is the other way to satisfy the rule.
    expect(
      loadEnv({
        ...withoutAck,
        MALWARE_SCANNER: "clamav",
        CLAMAV_HOST: "clamd",
      }).MALWARE_SCANNER,
    ).toBe("clamav");
  });

  it("rejects short secrets in production", () => {
    const msg = errorMessage(() =>
      loadEnv({ ...strongProdEnv, SESSION_SECRET: "short" }),
    );
    expect(msg).toContain("SESSION_SECRET");
    expect(msg).not.toContain('"short"');
  });

  it("requires STARTTLS by default in production unless SMTP_TLS opts out (audit 30)", () => {
    expect(loadEnv({ NODE_ENV: "development" }).SMTP_TLS).toBe("none");
    expect(loadEnv({ ...strongProdEnv, SMTP_PORT: "587" }).SMTP_TLS).toBe(
      "starttls",
    );
    expect(loadEnv({ ...strongProdEnv, SMTP_PORT: "465" }).SMTP_TLS).toBe(
      "implicit",
    );
    expect(loadEnv({ ...strongProdEnv, SMTP_TLS: "none" }).SMTP_TLS).toBe(
      "none",
    );
    const msg = errorMessage(() =>
      loadEnv({ NODE_ENV: "development", SMTP_TLS: "maybe-tls" }),
    );
    expect(msg).toContain("SMTP_TLS");
    expect(msg).not.toContain("maybe-tls");
  });
});
