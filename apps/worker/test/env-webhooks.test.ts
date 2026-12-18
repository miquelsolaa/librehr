import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { loadWorkerEnv } from "../src/env.js";

const PROD = {
  NODE_ENV: "production",
  DATABASE_MIGRATION_URL: "postgres://librehr_owner:owner_secret@db/librehr",
  WORKER_DATABASE_URL: "postgres://librehr_worker:worker_secret@db/librehr",
  TIME_CHAIN_KEY: "prod-time-chain-key-9d1c5f3a7e2b6d0c4a8f",
} as const;
const KEY = randomBytes(32).toString("base64");
const OLD = randomBytes(32).toString("base64");
const DEV_KEY = "ZGV2X2VudmVsb3BlX21hc3Rlcl9rZXlfZm9yX2xvY2FsX2Rldg==";

// ADM-006: the worker opens webhook signing secrets with the API's keys.
describe("worker webhook env", () => {
  it("defaults to 7 days of delivery log and no private targets", () => {
    const env = loadWorkerEnv({ NODE_ENV: "development" });
    expect(env.WEBHOOKS).toEqual({
      allowPrivate: false,
      retentionDays: 7,
      envelope: null,
    });
  });

  it("passes the active and previous envelope keys through", () => {
    const env = loadWorkerEnv({
      ...PROD,
      ENVELOPE_MASTER_KEY: KEY,
      ENVELOPE_KEY_ID: "v2",
      ENVELOPE_PREVIOUS_KEYS: `v1:${OLD}`,
      WEBHOOK_DELIVERY_RETENTION_DAYS: "30",
    });
    expect(env.WEBHOOKS.envelope).toEqual({
      active: { id: "v2", key: KEY },
      previous: [{ id: "v1", key: OLD }],
    });
    expect(env.WEBHOOKS.retentionDays).toBe(30);
  });

  it("starts in production without a key (deliveries then fail visibly)", () => {
    expect(loadWorkerEnv({ ...PROD }).WEBHOOKS.envelope).toBeNull();
  });

  it("refuses the development key and private targets in production", () => {
    expect(() =>
      loadWorkerEnv({ ...PROD, ENVELOPE_MASTER_KEY: DEV_KEY }),
    ).toThrow(/ENVELOPE_MASTER_KEY must not be the public development key/);
    expect(() =>
      loadWorkerEnv({ ...PROD, WEBHOOKS_ALLOW_PRIVATE: "true" }),
    ).toThrow(/WEBHOOKS_ALLOW_PRIVATE/);
  });

  it("refuses a malformed key without echoing it", () => {
    let message = "";
    try {
      loadWorkerEnv({ ...PROD, ENVELOPE_MASTER_KEY: "a passphrase-ish value" });
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toContain("ENVELOPE_MASTER_KEY must be base64");
    expect(message).not.toContain("passphrase-ish");
    expect(() =>
      loadWorkerEnv({
        ...PROD,
        ENVELOPE_MASTER_KEY: KEY,
        ENVELOPE_PREVIOUS_KEYS: "v1:short",
      }),
    ).toThrow(/ENVELOPE_PREVIOUS_KEYS/);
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
