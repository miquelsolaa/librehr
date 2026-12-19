// Development defaults, secret names and URL helpers shared by the env schema
// fragments and the production checks.
// Development-only defaults. They are public (they live in the repo), so
// production must never run with them; see env-refine.ts.
export const DEV_DATABASE_URL =
  "postgres://librehr_app:librehr_dev_password@localhost:5432/librehr";
export const DEV_DATABASE_MIGRATION_URL =
  "postgres://librehr_owner:librehr_dev_password@localhost:5432/librehr";
export const DEV_BETTER_AUTH_SECRET =
  "dev_auth_secret_must_be_changed_in_production_min_32_chars";
export const DEV_ENVELOPE_MASTER_KEY =
  "ZGV2X2VudmVsb3BlX21hc3Rlcl9rZXlfZm9yX2xvY2FsX2Rldg==";
// Same value as @librehr/db's DEV_WEBHOOK_SECRET_KEY (32 bytes, base64).
export const DEV_WEBHOOK_SECRET_KEY =
  "ZGV2X3dlYmhvb2tfc2VjcmV0X2tleV9jaGFuZ2VfbWU=";
export const DEV_SESSION_SECRET =
  "dev_session_secret_must_be_changed_in_production_32";
export const DEV_TIME_CHAIN_KEY =
  "dev_time_chain_key_must_be_changed_in_production_32";

/** Secrets that may also be provided as `<NAME>_FILE` (Docker secrets). */
export const FILE_SECRETS = [
  "BETTER_AUTH_SECRET",
  "ENVELOPE_MASTER_KEY",
  "SESSION_SECRET",
  "TIME_CHAIN_KEY",
  "WEBHOOK_SECRET_KEY",
] as const;

/** Optional secrets that also accept `<NAME>_FILE`; they have no default. */
export const OPTIONAL_FILE_SECRETS = [
  "SETUP_TOKEN",
  "STORAGE_S3_SECRET_ACCESS_KEY",
] as const;

export const DEV_SECRET_VALUES: Record<(typeof FILE_SECRETS)[number], string> =
  {
    BETTER_AUTH_SECRET: DEV_BETTER_AUTH_SECRET,
    ENVELOPE_MASTER_KEY: DEV_ENVELOPE_MASTER_KEY,
    SESSION_SECRET: DEV_SESSION_SECRET,
    TIME_CHAIN_KEY: DEV_TIME_CHAIN_KEY,
    WEBHOOK_SECRET_KEY: DEV_WEBHOOK_SECRET_KEY,
  };

// Decrypt-only keys after a rotation; a list, so it is not one of the 32+
// character secrets above, but it may come from a file all the same.
export const FILE_VALUES = [...FILE_SECRETS, "ENVELOPE_PREVIOUS_KEYS"] as const;

export const PROD_HINT = "generate one with `openssl rand -base64 32`";

export const DEV_BETTER_AUTH_URL = "http://localhost:3001";
export const DEV_APP_URL = "http://localhost:3000";

export function isLocalhostUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname;
    return host === "localhost" || host === "127.0.0.1" || host === "[::1]";
  } catch {
    return false;
  }
}
