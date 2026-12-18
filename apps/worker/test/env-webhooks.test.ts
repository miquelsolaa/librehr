import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { DEV_WEBHOOK_SECRET_KEY } from "@librehr/db";
import { loadWorkerEnv } from "../src/env.js";

const KEY = randomBytes(32).toString("base64");
const PROD = {
  NODE_ENV: "production",
  DATABASE_MIGRATION_URL: "postgres://librehr_owner:owner_secret@db/librehr",
  WORKER_DATABASE_URL: "postgres://librehr_worker:worker_secret@db/librehr",
  TIME_CHAIN_KEY: "prod-time-chain-key-9d1c5f3a7e2b6d0c4a8f",
} as const;

// ADM-006: the worker opens webhook signing secrets with WEBHOOK_SECRET_KEY,
// a key used for nothing else; it never holds ENVELOPE_MASTER_KEY.
describe("worker webhook env", () => {
  it("defaults to 7 days of delivery log, no private targets, no key", () => {
    const env = loadWorkerEnv({ NODE_ENV: "development" });
    expect(env.WEBHOOKS).toEqual({
      allowPrivate: false,
      retentionDays: 7,
      secretKey: undefined,
    });
  });

  it("passes the webhook secret key through", () => {
    const env = loadWorkerEnv({
      ...PROD,
      WEBHOOK_SECRET_KEY: KEY,
      WEBHOOK_DELIVERY_RETENTION_DAYS: "30",
    });
    expect(env.WEBHOOKS.secretKey).toBe(KEY);
    expect(env.WEBHOOKS.retentionDays).toBe(30);
  });

  it("refuses to start in production without the key", () => {
    expect(() => loadWorkerEnv({ ...PROD })).toThrow(
      /WEBHOOK_SECRET_KEY \(or WEBHOOK_SECRET_KEY_FILE\) is required in production/,
    );
    expect(() => loadWorkerEnv({ ...PROD, WEBHOOK_SECRET_KEY: "" })).toThrow(
      /is required in production/,
    );
    // The envelope key is not a substitute: the worker ignores it.
    expect(() => loadWorkerEnv({ ...PROD, ENVELOPE_MASTER_KEY: KEY })).toThrow(
      /WEBHOOK_SECRET_KEY/,
    );
  });

  it("reads the key from WEBHOOK_SECRET_KEY_FILE, which wins", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "worker-env-"));
    try {
      const keyFile = path.join(dir, "webhook_secret_key");
      fs.writeFileSync(keyFile, `${KEY}\n`);
      const env = loadWorkerEnv({
        ...PROD,
        WEBHOOK_SECRET_KEY: randomBytes(32).toString("base64"),
        WEBHOOK_SECRET_KEY_FILE: keyFile,
      });
      expect(env.WEBHOOKS.secretKey).toBe(KEY);
      // An empty file is no key: production still refuses.
      fs.writeFileSync(keyFile, "\n");
      expect(() =>
        loadWorkerEnv({ ...PROD, WEBHOOK_SECRET_KEY_FILE: keyFile }),
      ).toThrow(/is required in production/);
      expect(() =>
        loadWorkerEnv({
          ...PROD,
          WEBHOOK_SECRET_KEY_FILE: path.join(dir, "missing"),
        }),
      ).toThrow(/WEBHOOK_SECRET_KEY_FILE points to a file that does not exist/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("refuses the development key and private targets in production", () => {
    expect(() =>
      loadWorkerEnv({ ...PROD, WEBHOOK_SECRET_KEY: DEV_WEBHOOK_SECRET_KEY }),
    ).toThrow(/WEBHOOK_SECRET_KEY must not be the public development key/);
    expect(() =>
      loadWorkerEnv({
        ...PROD,
        WEBHOOK_SECRET_KEY: KEY,
        WEBHOOKS_ALLOW_PRIVATE: "true",
      }),
    ).toThrow(/WEBHOOKS_ALLOW_PRIVATE/);
  });

  it("refuses a malformed key in any environment without echoing it", () => {
    for (const NODE_ENV of ["production", "development"] as const) {
      let message = "";
      try {
        loadWorkerEnv({
          ...PROD,
          NODE_ENV,
          WEBHOOK_SECRET_KEY: "a passphrase-ish value",
        });
      } catch (err) {
        message = (err as Error).message;
      }
      expect(message).toContain("WEBHOOK_SECRET_KEY must be base64");
      expect(message).not.toContain("passphrase-ish");
    }
  });

  it("bounds the retention period", () => {
    expect(() =>
      loadWorkerEnv({ NODE_ENV: "test", WEBHOOK_DELIVERY_RETENTION_DAYS: "0" }),
    ).toThrow();
    expect(() =>
      loadWorkerEnv({
        NODE_ENV: "test",
        WEBHOOK_DELIVERY_RETENTION_DAYS: "91",
      }),
    ).toThrow();
  });
});
