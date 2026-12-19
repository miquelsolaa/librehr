import { serve } from "@hono/node-server";
import postgres from "postgres";
import { runMigrations } from "@librehr/db/migrate";
import { configureEnvelopeKeys, configureWebhookSecretKey } from "@librehr/db";
import { assertRuntimeRole } from "@librehr/db/db-roles";
import { loadEnv } from "./env.js";
import { createApp } from "./app.js";
import {
  StorageUnavailableError,
  openStorage,
} from "./adapters/storage-open.js";
import type { StoragePort } from "./ports/storage.js";
import { ClamAvMalwareScanner } from "./adapters/malware-scanner-clamav.js";
import { NoopMalwareScanner } from "./adapters/malware-scanner-noop.js";
import { loadEdition } from "./extensions/load.js";
import { BetterAuthAdapter } from "./adapters/better-auth.js";
import { SmtpMailAdapter } from "./adapters/mail-smtp.js";
import { logger } from "./middleware/logger.js";
import { isSsoEnforcementActive } from "./lib/sso-enforcement.js";

const SETUP_INSTRUCTIONS =
  "Instance not set up: open /setup in the web app and enter the setup token. " +
  "Print it with `docker compose exec api node --import tsx apps/api/src/cli/setup-token.ts` " +
  "(or `pnpm --filter @librehr/api setup-token` from a source checkout).";

async function bootstrap() {
  const env = loadEnv();
  // loadEnv resolves ENVELOPE_MASTER_KEY_FILE into env only; hand the keys to
  // the crypto layer instead of letting it read process.env.
  configureEnvelopeKeys({
    active: { id: env.ENVELOPE_KEY_ID, key: env.ENVELOPE_MASTER_KEY },
    previous: env.ENVELOPE_PREVIOUS_KEYS,
  });
  configureWebhookSecretKey(env.WEBHOOK_SECRET_KEY);

  logger.info({
    msg: "Bootstrapping LibreHR API...",
    env: env.NODE_ENV,
    port: env.PORT,
  });

  // 1. Run migrations automatically with advisory lock
  try {
    await runMigrations(env.DATABASE_MIGRATION_URL);
  } catch (err) {
    logger.error({
      msg: "Database migration failed during bootstrap",
      err: String(err),
    });
    // In production we exit if migrations fail
    if (env.NODE_ENV === "production") {
      process.exit(1);
    }
  }

  // 2. Every request, including identity lookups, runs on the restricted
  // runtime role (librehr_app, NOBYPASSRLS). The owner role in
  // DATABASE_MIGRATION_URL is only used for migrations above.
  const sql = postgres(env.DATABASE_URL, { max: env.DATABASE_POOL_MAX });
  // The name check in loadEnv cannot see a superuser with another name, so
  // ask the server: a SUPERUSER or BYPASSRLS role ignores RLS for every tenant.
  try {
    await assertRuntimeRole(sql, {
      variable: "DATABASE_URL",
      expectedRole: "librehr_app",
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (env.NODE_ENV === "production") {
      logger.error({ msg: message });
      process.exit(1);
    }
    logger.warn({ msg: `${message} Production refuses to start like this.` });
  }
  const mailPort = new SmtpMailAdapter({
    host: env.SMTP_HOST,
    port: env.SMTP_PORT,
    user: env.SMTP_USER,
    pass: env.SMTP_PASS,
    from: env.SMTP_FROM,
    tls: env.SMTP_TLS,
  });
  if (env.SMTP_TLS === "none" && env.NODE_ENV === "production") {
    logger.warn({
      msg: "SMTP_TLS=none: mail and SMTP credentials can travel unencrypted; use it only for a relay on this host or a private network",
    });
  }

  // 3. Resolve the edition offline (LIC-001/002); Community without a key.
  const edition = await loadEdition({
    licenseKey: env.LIBREHR_LICENSE_KEY,
    publicKeyPem: env.LIBREHR_LICENSE_PUBLIC_KEY,
    warn: (msg, status) => logger.warn({ msg, licenseStatus: status }),
  });
  logger.info({
    msg: "LibreHR edition resolved",
    edition: edition.license.edition,
    features: edition.license.features,
  });

  let storagePort: StoragePort;
  try {
    storagePort = await openStorage(env);
  } catch (err) {
    const local = env.STORAGE_DRIVER === "local";
    logger.error({
      msg: local
        ? "Storage directory is not writable by the API user; see docs/guides/upgrading.md"
        : "S3 storage bucket is not reachable with the configured endpoint and keys; see docs/guides/self-hosting.md",
      storageDriver: env.STORAGE_DRIVER,
      ...(local ? { storageDir: env.STORAGE_LOCAL_DIR } : {}),
      code: err instanceof StorageUnavailableError ? err.reason : "unknown",
    });
    process.exit(1);
  }

  // DOC-004: uploads are scanned by the clamd the operator configured, or
  // accepted unscanned when MALWARE_SCANNER=none (the default).
  const malwareScanner = env.CLAMAV
    ? new ClamAvMalwareScanner(env.CLAMAV)
    : new NoopMalwareScanner();
  logger.info({ msg: "Malware scan configured", scanner: malwareScanner.name });

  // AUTH-004: "Require SSO" applies only with a licence granting sso;
  // otherwise it is stored but inert.
  const authPort = new BetterAuthAdapter(sql, {
    ssoEnforcement: isSsoEnforcementActive(edition.license),
  });

  // 4. Create Hono application
  const app = createApp({
    sql,
    authPort,
    license: edition.license,
    extensions: edition.extensions,
    mailPort,
    storagePort,
    malwareScanner,
    sessionSecret: env.SESSION_SECRET,
    setupToken: env.SETUP_TOKEN,
    timeChainKey: env.TIME_CHAIN_KEY,
    nodeEnv: env.NODE_ENV,
    trustProxy: env.TRUST_PROXY,
    reportMinGroupSize: env.REPORT_MIN_GROUP_SIZE,
    globalRateLimit: {
      userPerMinute: env.API_RATE_LIMIT_USER_PER_MIN,
      ipPerMinute: env.API_RATE_LIMIT_IP_PER_MIN,
    },
    config: {
      nodeEnv: env.NODE_ENV,
      appUrl: env.APP_URL,
      corsOrigins: env.CORS_ORIGINS,
      publicApiUrl: env.BETTER_AUTH_URL,
      webhooksAllowPrivate: env.WEBHOOKS_ALLOW_PRIVATE,
    },
  });

  // ORG-001: until the wizard has run, tell the operator how to read the
  // setup token. The token itself is a secret and is never logged.
  try {
    const [row] = await sql<{ exists: boolean }[]>`
      SELECT EXISTS (SELECT 1 FROM organizations) AS "exists"
    `;
    if (row?.exists !== true) {
      logger.warn({ msg: SETUP_INSTRUCTIONS });
    }
  } catch (err) {
    logger.warn({
      msg: "Could not check whether the instance is set up",
      err: String(err),
    });
  }

  // 5. Start HTTP server
  serve(
    {
      fetch: app.fetch,
      port: env.PORT,
    },
    (info) => {
      logger.info({
        msg: `LibreHR API listening on port ${info.port}`,
        url: `http://localhost:${info.port}`,
      });
    },
  );
}

bootstrap().catch((err) => {
  process.stderr.write(`Fatal bootstrap error: ${String(err)}\n`);
  process.exit(1);
});
