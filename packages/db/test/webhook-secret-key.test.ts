import { randomBytes, randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  configureEnvelopeKeys,
  configureWebhookSecretKey,
  DEV_WEBHOOK_SECRET_KEY,
  EncryptedColumnError,
  getWebhookSecretKey,
  openColumn,
  openWebhookSecret,
  sealColumn,
  sealWebhookSecret,
} from "../src/index.js";

const ref = () => ({
  table: "webhooks" as const,
  column: "secret" as const,
  organizationId: randomUUID(),
  rowId: randomUUID(),
});
const key = () => randomBytes(32).toString("base64");

// ADM-006: webhook signing secrets use WEBHOOK_SECRET_KEY, never the
// instance envelope key, so the delivery worker holds no envelope key.
describe("webhook secret key", () => {
  afterEach(() => {
    configureWebhookSecretKey(undefined);
    configureEnvelopeKeys(undefined);
    vi.unstubAllEnvs();
  });

  it("seals and opens a secret bound to its row", () => {
    configureWebhookSecretKey(key());
    const r = ref();
    const sealed = sealWebhookSecret("whsec_abc", r);
    expect(sealed).not.toContain("whsec_abc");
    expect(openWebhookSecret(sealed, r)).toBe("whsec_abc");
    expect(() => openWebhookSecret(sealed, ref())).toThrow(
      EncryptedColumnError,
    );
  });

  it("is independent of the envelope key in both directions", () => {
    configureEnvelopeKeys({ active: { id: "v1", key: key() } });
    configureWebhookSecretKey(key());
    const r = ref();
    const sealed = sealWebhookSecret("whsec_abc", r);
    expect(() => openColumn(sealed, r)).toThrow(EncryptedColumnError);
    expect(() => openWebhookSecret(sealColumn("whsec_abc", r), r)).toThrow(
      EncryptedColumnError,
    );
  });

  it("does not open a secret sealed under another webhook key", () => {
    configureWebhookSecretKey(key());
    const r = ref();
    const sealed = sealWebhookSecret("whsec_abc", r);
    configureWebhookSecretKey(key());
    expect(() => openWebhookSecret(sealed, r)).toThrow(EncryptedColumnError);
  });

  it("refuses a missing or public key in production, never echoing it", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("WEBHOOK_SECRET_KEY", "");
    expect(() => getWebhookSecretKey()).toThrow(/WEBHOOK_SECRET_KEY/);
    configureWebhookSecretKey(DEV_WEBHOOK_SECRET_KEY);
    expect(() => getWebhookSecretKey()).toThrow(/development key/);
    configureWebhookSecretKey("a passphrase-ish value");
    expect(() => getWebhookSecretKey()).toThrow(/32 bytes/);
    try {
      getWebhookSecretKey();
    } catch (err) {
      expect((err as Error).message).not.toContain("passphrase-ish");
    }
  });

  it("falls back to the public development key outside production", () => {
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("WEBHOOK_SECRET_KEY", "");
    expect(getWebhookSecretKey()).toEqual(
      Buffer.from(DEV_WEBHOOK_SECRET_KEY, "base64"),
    );
  });
});
