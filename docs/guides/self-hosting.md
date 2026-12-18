# Self-Hosting LibreHR

LibreHR is designed to be easily self-hostable on any standard Linux server, VPS, or cloud instance running Docker.

## System Requirements

- **OS:** Linux (Ubuntu 22.04+, Debian 12+, RHEL 9+)
- **CPU:** 2 vCPUs minimum
- **RAM:** 4 GB minimum (8 GB recommended for production)
- **Disk:** 20 GB SSD
- **Docker:** Engine 24+ and Docker Compose 2+

---

## 1. Quickstart with Docker Compose

1. **Clone the repository:**

   ```bash
   git clone https://github.com/miquelsolaa/librehr.git
   cd librehr
   # Once releases are published, check out the tag you run, for example:
   # git checkout vX.Y.Z
   ```

   The checkout provides the compose file, the Caddyfile, the Postgres init
   script and the backup scripts. The application itself runs from published
   images (see [Container images](#container-images)).

2. **Configure environment:**

   Create a `.env` file (keep it out of version control, readable only by the
   operator). The production compose file has **no defaults for secrets**: it
   refuses to start if any required variable is missing, and the API refuses to
   start in `NODE_ENV=production` if a secret is shorter than 32 characters or
   is one of the public development values from `.env.example`.

   Generate each secret separately (never reuse one value for two variables).
   Database role passwords (`POSTGRES_PASSWORD`, `LIBREHR_OWNER_PASSWORD`,
   `LIBREHR_APP_PASSWORD`, `LIBREHR_WORKER_PASSWORD`) are placed inside `postgres://user:password@host`
   URLs, so generate them as hex, which is URL-safe:

   ```bash
   openssl rand -hex 32      # database role passwords
   openssl rand -base64 32   # all other secrets
   ```

   Base64 output can contain `/` and `+`, which break URL parsing. If you choose
   a database password yourself, URL-encode it wherever it appears in a URL
   (`/` as `%2F`, `+` as `%2B`, `@` as `%40`, ...). The API and worker refuse to
   start with an unparseable database URL (the error names the variable, never
   its value).

   | Variable                     | Required             | Purpose                                                                                                                                                                                                                                                    |
   | ---------------------------- | -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
   | `LIBREHR_VERSION`            | yes                  | Release whose images to run, e.g. `1.0.0` (no `latest`); see [Container images](#container-images)                                                                                                                                                         |
   | `LIBREHR_IMAGE_PREFIX`       | yes                  | Registry path of the images, from the release notes (no default); see [Container images](#container-images)                                                                                                                                                |
   | `POSTGRES_PASSWORD`          | yes                  | Bootstrap superuser of the Postgres container (hex)                                                                                                                                                                                                        |
   | `LIBREHR_OWNER_PASSWORD`     | yes                  | `librehr_owner` role: owns the schema, runs migrations and the worker's pg-boss queue (hex)                                                                                                                                                                |
   | `LIBREHR_APP_PASSWORD`       | yes                  | `librehr_app` role: runtime role, always bound by Row-Level Security (hex)                                                                                                                                                                                 |
   | `LIBREHR_WORKER_PASSWORD`    | yes                  | `librehr_worker` role: runtime role for worker job handlers; inherits `librehr_app` plus a few export grants, bound by RLS (hex)                                                                                                                           |
   | `BETTER_AUTH_SECRET`         | yes                  | Validated at startup (unique, 32+ characters) but not used by the current release                                                                                                                                                                          |
   | `SESSION_SECRET`             | yes                  | Signs two-factor sign-in challenges and keys the rate-limit counters; the first-run setup token is derived from it. Use the same value on every API replica; changing it invalidates pending two-factor challenges and resets every rate limit and lockout |
   | `SETUP_TOKEN`                | no                   | Your own first-run setup token (32+ characters) instead of the derived one; see [First-run setup token](#first-run-setup-token)                                                                                                                            |
   | `ENVELOPE_MASTER_KEY`        | yes                  | Encrypts sensitive fields at rest. **Back it up: losing it loses that data**                                                                                                                                                                               |
   | `ENVELOPE_KEY_ID`            | no                   | Id of the active `ENVELOPE_MASTER_KEY`, stored with each encrypted value (default `v1`); change it only to rotate; see [key rotation](#rotating-the-encryption-key)                                                                                        |
   | `ENVELOPE_PREVIOUS_KEYS`     | no                   | Rotated-out keys as `id:key,id:key`; they only decrypt. See [key rotation](#rotating-the-encryption-key)                                                                                                                                                   |
   | `TIME_CHAIN_KEY`             | yes                  | Keys the tamper-evidence chain of time records (api and worker). **Keep it: changing it makes existing records unverifiable**                                                                                                                              |
   | `WEBHOOK_SECRET_KEY`         | yes                  | Seals webhook signing secrets only (api and worker, same value; base64 of 32 bytes, different from `ENVELOPE_MASTER_KEY`). Losing it means rotating every webhook's secret; see [webhooks](webhooks.md#operator-settings)                                  |
   | `BETTER_AUTH_URL`            | yes                  | Public origin of the API. With the bundled Caddyfile, the same value as `APP_URL` (production refuses a `localhost` value)                                                                                                                                 |
   | `APP_URL`                    | yes                  | Public URL of the web app, e.g. `https://hr.example.com` (production refuses a `localhost` value)                                                                                                                                                          |
   | `DOMAIN`                     | yes                  | Host name Caddy serves and requests a certificate for: the host of `APP_URL`, e.g. `hr.example.com`                                                                                                                                                        |
   | `PUBLIC_API_URL`             | no                   | Build override only: browser-facing API URL baked into the web image. Leave empty (same origin); see [Public URLs](#public-urls-and-the-reverse-proxy)                                                                                                     |
   | `POSTGRES_DB`                | no                   | Database name (default `librehr`)                                                                                                                                                                                                                          |
   | `POSTGRES_USER`              | no                   | Bootstrap superuser name (default `librehr`); the API refuses a `DATABASE_URL` that connects as it                                                                                                                                                         |
   | `SMTP_HOST`                  | yes                  | Your SMTP relay (`SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` are optional)                                                                                                                                                                          |
   | `SMTP_TLS`                   | no                   | `starttls`, `implicit` or `none`. Unset: implicit TLS on port 465, otherwise STARTTLS is required in production. `none` only for a relay on the same host or a private network; see [Outbound mail](#outbound-mail-smtp)                                   |
   | `MALWARE_SCAN_UNSCANNED_ACK` | yes, unless `clamav` | Set to `true` to accept uploads unscanned. With `MALWARE_SCANNER=none` (the default) the API refuses to start in production without it; see [Malware scan](#malware-scan)                                                                                  |
   | `MALWARE_SCANNER`            | no                   | `none` (default) or `clamav` with your own clamd; see [Malware scan](#malware-scan)                                                                                                                                                                        |
   | `CORS_ORIGINS`               | no                   | Further browser origins allowed to call the API with credentials, comma-separated. `APP_URL` is always allowed. Not needed with the bundled Caddyfile                                                                                                      |
   | `TRUST_PROXY`                | no                   | Number of reverse proxies in front of the API; the compose file defaults it to `1` for Caddy (the API alone defaults to `0`). See below                                                                                                                    |
   | `LIBREHR_LICENSE_KEY`        | no                   | Business licence key; empty runs the Community edition. See [Editions and licence key](#2a-editions-and-licence-key)                                                                                                                                       |
   | `REPORT_MIN_GROUP_SIZE`      | no                   | Smallest department whose absence figures the HR summary shows (default `5`); smaller groups are suppressed (RPT-001)                                                                                                                                      |
   | `DATABASE_POOL_MAX`          | no                   | Most Postgres connections one API process keeps open (default `20`, from 1 to 500). Each API replica has its own pool, so replicas times this value, plus the worker, must stay below the server's `max_connections`                                       |
   | `LIBREHR_EDITION`            | no                   | Build override only: `business` builds the images with `ee/` (default `community`)                                                                                                                                                                         |
   | `SCHEDULER_*`                | no                   | Worker job scheduler: on by default; see [the job scheduler guide](job-scheduler.md)                                                                                                                                                                       |
   | `TIME_EXPORT_*`              | no                   | Worker: `TIME_EXPORT_FILE_TTL_HOURS` (default 168) and `TIME_EXPORT_MAX_FILE_MB` (default 100); see [Background export files](#background-export-files)                                                                                                    |
   | `STORAGE_DRIVER`             | no                   | `local` (default) or `s3`; any other value makes the API refuse to start. See [Document storage](#document-storage)                                                                                                                                        |
   | `STORAGE_S3_*`               | with `s3`            | Endpoint, bucket and keys of the S3-compatible bucket; see [Document storage](#document-storage)                                                                                                                                                           |
   | `STORAGE_LOCAL_DIR`          | no                   | Directory for uploaded document files. The compose file sets `/data/storage`, the `librehr_storage` volume; back it up                                                                                                                                     |
   | `LOG_LEVEL`                  | no                   | pino log level of the API and worker (default `info`). Not passed by the bundled compose file: add it to the `api` and `worker` environment to change it                                                                                                   |

   **Mail relay without TLS.** In production the API and the worker require
   STARTTLS on every SMTP port but 465 (implicit TLS there). The stack still
   starts with a relay that offers no TLS, but every invitation, verification,
   password reset and notice email then fails (`ETLS` or a STARTTLS error in
   the logs). If your relay offers no TLS and runs on the same host or a
   private network, such as a local Postfix container or a Mailpit you run
   to catch mail while trying LibreHR out, say so explicitly:

   ```bash
   SMTP_HOST=mailpit     # the relay's name on the compose network, not localhost
   SMTP_PORT=1025
   SMTP_TLS=none         # plaintext only for a relay on this host or a private network
   ```

   The production compose file bundles no relay (Mailpit is only in
   `docker-compose.dev.yml`): add the service yourself, for example in an
   override file passed with a second `-f`, so it joins the stack's network.
   Inside a container `localhost` is the container itself.
   Never set `SMTP_TLS=none` for a relay reached over the internet; see
   [Outbound mail](#outbound-mail-smtp).

   In production the API also refuses a `DATABASE_URL` that connects as
   `librehr_owner`, as the migration role, or as the bootstrap superuser
   (`postgres` or `POSTGRES_USER`): requests must run as `librehr_app`.
   That check goes by name. At start-up the API and the worker also ask
   Postgres for the attributes of the role they are connected as
   (`DATABASE_URL`, `WORKER_DATABASE_URL`) and refuse to start when it is a
   superuser or has `BYPASSRLS`, whatever its name: such a role ignores
   row-level security for every organization. The fix is to point the
   variable at `librehr_app` (API) or `librehr_worker` (worker). Migrations,
   seeds and pg-boss keep using `librehr_owner` and are not affected. Outside
   production the same finding is logged as a warning.

   The compose file sets `NODE_ENV`, `PORT`, `DATABASE_URL` and
   `DATABASE_MIGRATION_URL` itself from the values above.
   `WEBHOOKS_ALLOW_PRIVATE` and `LIBREHR_LICENSE_PUBLIC_KEY` are for
   development only: the API refuses to start in production with webhooks to
   private addresses enabled or with a licence public key set (the worker
   refuses `WEBHOOKS_ALLOW_PRIVATE` in production too).

   `ENVELOPE_MASTER_KEY` and every `ENVELOPE_PREVIOUS_KEYS` entry must be base64
   of exactly 32 bytes (`openssl rand -base64 32`). Passphrases are refused, in
   every environment (see [Rotating the encryption key](#rotating-the-encryption-key)).

   The API also accepts `<NAME>_FILE` (for example `ENVELOPE_MASTER_KEY_FILE`
   or `ENVELOPE_PREVIOUS_KEYS_FILE`) for the five application secrets, the
   previous-key list and `SETUP_TOKEN`, and the worker accepts
   `TIME_CHAIN_KEY_FILE` and `WEBHOOK_SECRET_KEY_FILE`, to use Docker secrets
   instead of plain environment variables. The bundled compose file passes
   `WEBHOOK_SECRET_KEY_FILE` to both (mount the secret at the same path in the
   api and the worker) and plain variables for the rest; adapt it if you
   switch those to `_FILE`.

   The worker holds no `ENVELOPE_*` key and decrypts no personal field: it
   only opens webhook signing secrets, with `WEBHOOK_SECRET_KEY`. Both the API
   and the worker refuse to start in production without that key, with the
   public development value, or (API) when it equals `ENVELOPE_MASTER_KEY`.

   Compose derives the database URLs from these passwords: the API serves
   requests as `librehr_app` (`DATABASE_URL`) and runs migrations as
   `librehr_owner` (`DATABASE_MIGRATION_URL`). The worker runs its job
   handlers as `librehr_worker` (`WORKER_DATABASE_URL`) and uses
   `librehr_owner` only for pg-boss, which owns the `pgboss` schema; in
   production it refuses to start without `WORKER_DATABASE_URL` or with one
   that connects as the owner. No role is a superuser or has `BYPASSRLS`; the
   bootstrap superuser is only used by the init script. Without the bundled
   compose file, see [Database roles and passwords](#database-roles-and-passwords).

   `TRUST_PROXY` (optional, default `0`) is the number of reverse proxies in
   front of the API that append to `X-Forwarded-For`. The bundled compose file
   sets it to `1` for Caddy. The API rate-limits sign-in and two-factor
   attempts by client IP, taking the right-most address it did not get from a
   trusted proxy; with `0` it ignores the header and uses the socket address.
   Never set it higher than your real number of proxies, or clients can spoof
   their IP and escape the limit.

   The compose file passes the same value to the web server, which sits behind
   the same Caddy. When it renders the first directory page it calls the API
   with the visitor's address, read from `X-Forwarded-For` through exactly
   that many hops, so the API counts those calls against the visitor and not
   against the web container's address that every visitor shares. If your web
   server and API sit behind different numbers of proxies, set the web
   server's `TRUST_PROXY` to its own count. With `0` it forwards nothing and
   its calls count against its own address; if the API refuses them, the
   directory loads from the browser instead.

   The role passwords are applied by `infra/postgres/init/00-roles.sh` only
   when the Postgres data volume is created for the first time. To change them
   later, see [Database roles and passwords](#database-roles-and-passwords).

3. **Start the stack** (pulls the images of `LIBREHR_VERSION`):

   ```bash
   docker compose --env-file .env -f infra/compose/docker-compose.yml up -d
   ```

4. **Verify installation:**
   Only Caddy publishes ports; the web app and API are reached through it.
   Visit `APP_URL` or check system health:

   ```bash
   curl https://hr.example.com/healthz
   ```

   `docker compose -f infra/compose/docker-compose.yml ps` should show
   `postgres`, `api`, `worker` and `web` as `healthy`. CI starts this same
   compose file with freshly built images on every change to the images
   (the "Compose smoke test" job in `.github/workflows/ci.yml`), and every
   release starts it with the published images
   (`.github/workflows/images.yml`).

5. **Run the setup wizard:** print the setup token (below), open
   `APP_URL/setup` and enter it with your organization and administrator
   details.

### Container images

Each release publishes three Community edition images to the GitHub
Container Registry, for `linux/amd64` and `linux/arm64`:

> [!NOTE]
> Images are published from the first release tag on. Until a release lists
> its image names, build them from source with the build override below.

| Image                           | Runs                               |
| ------------------------------- | ---------------------------------- |
| `<LIBREHR_IMAGE_PREFIX>-api`    | REST API; runs migrations at start |
| `<LIBREHR_IMAGE_PREFIX>-worker` | Background jobs (pg-boss)          |
| `<LIBREHR_IMAGE_PREFIX>-web`    | Next.js web app                    |

The registry namespace is not decided yet. Each GitHub Release lists the
exact image names; set `LIBREHR_IMAGE_PREFIX` in `.env` to the path it
gives (for example `ghcr.io/<namespace>/librehr`). The compose file has no
default prefix on purpose, so it never pulls from a namespace you did not
choose.

- Tags are the release version (`X.Y.Z`) and its minor line (`X.Y`, which
  moves to the latest patch release). There is no `latest`: the compose file
  requires `LIBREHR_VERSION`, so an upgrade, which migrates the database when
  the new API starts, only happens when you change it
  ([upgrading.md](upgrading.md)).
- Each image carries a build provenance attestation and an SBOM (SPDX)
  generated by BuildKit: `docker buildx imagetools inspect
<LIBREHR_IMAGE_PREFIX>-api:X.Y.Z --format '{{ json .SBOM }}'`.
- To use a mirror, for example your own registry, point
  `LIBREHR_IMAGE_PREFIX` at it; the images are named `<prefix>-api`,
  `<prefix>-worker` and `<prefix>-web`.
- The published web image calls the API on its own origin (empty
  `PUBLIC_API_URL`), as the bundled Caddyfile needs.

**Building from source.** Add the build override to every compose command
to build the images from your checkout instead. You need it for the Business
edition (`LIBREHR_EDITION=business`, which adds `ee/` under `ee/LICENSE`;
see [editions](../editions.md)), for a `PUBLIC_API_URL` other than the web
app's own origin, and for unreleased code:

```bash
COMPOSE="docker compose --env-file .env -f infra/compose/docker-compose.yml -f infra/compose/docker-compose.build.yml"
$COMPOSE up -d --build
```

`LIBREHR_VERSION` and `LIBREHR_IMAGE_PREFIX` are still required by the
base file (any prefix works, for example `localhost/librehr`); the version
only tags the local images, which are named `localhost/librehr-{api,worker,web}` and are never pulled. For the
backup scripts, set `LIBREHR_COMPOSE` to the same command
([backup-restore.md](backup-restore.md)).

The Dockerfiles set `NEXT_TELEMETRY_DISABLED=1`, `TURBO_TELEMETRY_DISABLED=1`
and `DO_NOT_TRACK=1`, so building the images sends no build telemetry to the
Next.js or Turborepo vendors, and the published images were built the same
way. If you build outside Docker (`pnpm build` on the host), export the same
three variables first.

### First-run setup token

The setup wizard (`/setup`, `ORG-001`) creates the first organization and its
administrator. It is reachable as soon as the stack is up, so the API only
accepts it from someone holding the instance's **setup token**: an attacker
who finds a fresh instance first cannot claim it. Print the token on the
server:

```bash
docker compose --env-file .env -f infra/compose/docker-compose.yml exec api \
  node --import tsx apps/api/src/cli/setup-token.ts
```

From a source checkout (`pnpm dev`), run `pnpm --filter @librehr/api setup-token`.

- The token is derived from `SESSION_SECRET` (an HMAC, so the secret cannot
  be recovered from it). Every API replica computes the same value and
  nothing is stored. Changing `SESSION_SECRET` before setup changes the
  token; print it again.
- To choose the token yourself, set `SETUP_TOKEN` (or `SETUP_TOKEN_FILE`) to
  a value of at least 32 characters, for example `openssl rand -base64 32`.
  It replaces the derived token.
- The token is never written to the logs. While no organization exists the
  API logs a warning that tells you to run the command above, nothing more.
- The wizard sends the token in the `X-Setup-Token` header. A missing or
  wrong token gets 403 `SETUP_TOKEN_INVALID`, and every attempt counts
  against the setup rate limit (10 per client IP per 15 minutes). The audit
  entry of the setup records that a valid token was used, never the token.
- Once an organization exists the wizard is closed for good (409
  `SETUP_ALREADY_COMPLETED`), even with the right token. The token then has
  no use; you can remove `SETUP_TOKEN` from your environment.
- The API refuses every setup attempt if it has neither `SESSION_SECRET` nor
  `SETUP_TOKEN`; production cannot start without `SESSION_SECRET` anyway.

Optionally, you can also keep the wizard off the internet until setup is done,
for example by allowing `/v1/org/setup-wizard` only from your own network in
the Caddyfile. This is not needed for safety (the token is enough), and it
blocks finishing setup from elsewhere:

```caddyfile
handle /v1/* {
    @setup_remote {
        path /v1/org/setup-wizard
        not remote_ip 203.0.113.0/24
    }
    # Caddy runs respond before reverse_proxy inside one handle block.
    respond @setup_remote 403
    reverse_proxy api:3001
}
```

This replaces the `handle /v1/*` block of `Caddyfile.example`; put your own
address or network in place of the example range.

### Public URLs and the reverse proxy

The bundled `Caddyfile.example` serves everything from **one origin**
(`https://$DOMAIN`): `/v1/*`, `/healthz` and `/readyz` go to the API, and
everything else to the web app. The browser therefore calls the API on the
web app's own origin, which the session cookie requires (it is `httpOnly`,
`Secure` and `SameSite`, so it is only sent reliably to the same site).

- Set `APP_URL` and `BETTER_AUTH_URL` to the same value, for example
  `https://hr.example.com`, and `DOMAIN` to `hr.example.com`.
- Leave `PUBLIC_API_URL` empty. The web image is then built so the browser
  sends API requests to relative `/v1/...` paths. The internal address
  `http://api:3001` only works between containers; a browser cannot reach it.
- `NEXT_PUBLIC_API_URL` (fed from `PUBLIC_API_URL`) is **inlined into the
  browser bundle when the web image is built**. Setting it on the running
  container has no effect, and the published web image is built with it
  empty. If you need another value, build the web image from source with the
  [build override](#container-images) and rebuild it after each change:
  `docker compose --env-file .env -f infra/compose/docker-compose.yml -f infra/compose/docker-compose.build.yml build web`.
  Only set it if you serve the API from a different origin; that also needs
  the API's CORS configuration and cookie settings to allow it, which the
  bundled setup does not cover.
- The web server loads the first employee directory page through
  `INTERNAL_API_URL` using the request's LibreHR session cookie. Production
  Compose defaults to `http://api:3001` on its private network. For other
  deployments, set this runtime variable to the trusted origin of the same
  LibreHR API as seen by the web server. The URL must use HTTP or HTTPS and
  contain no credentials, path, query or fragment. Set it empty to load the
  directory through the browser only. Leave it empty if the browser's API
  session cookie is scoped away from the web host. The server reads only the
  session cookie, rejects redirects, and serves the personalized directory
  without caching. Pagination and filters continue to use the browser's API
  connection.
- The web image runs the Next.js standalone server (`node apps/web/server.js`)
  as a non-root user. It contains only the files that server needs, with no
  pnpm, sources or development dependencies. The server listens on port 3000
  on all IPv4 interfaces (`HOSTNAME=0.0.0.0`); if you write your own health
  probe, use `http://127.0.0.1:3000/api/healthz`, because `localhost` may
  resolve to the IPv6 loopback, where nothing listens.
- If you put your own reverse proxy (nginx, Traefik, a CDN) in front instead
  of the bundled Caddy, pass the web app's `Content-Security-Policy` header
  through unchanged and do not add a second one. Next.js sets a fresh nonce
  for its inline scripts on every page; a site-wide CSP from the proxy, or a
  copy of an old header, blocks those scripts and the app loads blank. For
  the same reason do not cache HTML responses at the proxy (no micro-caching
  of `/` or other pages): a cached page carries a stale nonce and personal
  data. Static assets under `/_next/static/` are fingerprinted and safe to
  cache.

**SSO callback.** Register this redirect URI with your identity provider:

```
https://hr.example.com/v1/sso/callback
```

That is `APP_URL` (equal to `BETTER_AUTH_URL`) followed by `/v1/sso/callback`.
There is no `/api` prefix: the proxy forwards `/v1/*` to the API unchanged.
Settings > Single Sign-On shows the exact value the API sends.

Single sign-on (`AUTH-004`) is a Business feature: a licence granting `sso`
is the only switch. `SSO_ENABLED` is no longer read and can be removed from
your `.env`. When you configure a provider:

- The issuer must be `https` and its OpenID discovery document must be
  reachable from the API (the same outbound guard as webhooks refuses
  internal addresses).
- For Microsoft Entra ID, use your tenant's issuer,
  `https://login.microsoftonline.com/<tenant-id>/v2.0`. Multi-tenant issuers
  (`/common`, `/organizations`, `/consumers`) are refused.
- People must already be members of the organization (invite them first,
  `AUTH-005`); single sign-on does not create accounts. Their email domain
  must be in the allowed domains, and the provider must mark the email as
  verified. Members with two-factor authentication still enter their code.
- A person who is also an active member of another organization on this
  instance cannot sign in with single sign-on: their password and second
  factors are shared across organizations, so one organization's provider
  must not act for them. They keep signing in with their email and password.
- An email domain can be enabled for single sign-on by one organization only.
  Saving an enabled configuration whose allowed domains another
  organization already uses is refused.

---

## 2. Production Security Checklist

- [ ] Enforce HTTPS using Caddy or your reverse proxy (`infra/compose/Caddyfile.example`). Session cookies are `Secure` when `NODE_ENV=production`, so the web app and API must be served over HTTPS from the same site (the bundled Caddyfile serves both from one origin).
- [ ] If you run several API replicas, give them all the same `SESSION_SECRET`. Rate limits and lockouts (sign-in, two-factor, kiosk PINs, setup, invitations, documents, employee import, exports, webhook tests) are kept in Postgres (`rate_limit_buckets`) and shared by every replica, timed by the database clock. Their keys are HMACs under a key derived from `SESSION_SECRET`, so replicas with different secrets count separately: rotating the secret resets every counter and lockout, and during a rolling rotation (old and new secret both serving) each client briefly gets up to twice its budget. The API refuses to start in production without `SESSION_SECRET`. IPv6 clients are counted per /64 network, IPv4 clients per address. A large site whose users all reach the API from one IPv6 /64 therefore shares one per-IP budget, as users behind one IPv4 NAT address already do; the per-account limits are unaffected. If Postgres is unreachable, rate-limited routes such as sign-in fail closed with a 500 rather than skip the limit. Kiosk PIN attempts are reserved per identifier and per client IP before the PIN is checked, so a burst across replicas never checks more PINs than those limits allow; a correct PIN, or an attempt refused because its identifier is locked, gives the IP's attempt back, so a shared kiosk's normal clock-ins never use up the site's failure budget. The correct PIN that reaches the IP limit locks the IP for as long as it takes to check it; attempts from that IP refused in that moment get a `Retry-After` of at most 3 seconds, and any refusal while a lock is under 3 seconds old does too (a lock that stays reports its full remaining time on the next try).
- [ ] Set `TRUST_PROXY` to the exact number of reverse proxies in front of the API (`1` with the bundled Caddy).
- [ ] Ensure database port 5432 is not exposed to the public internet (bind to internal Docker network only).
- [ ] Check owners, grants and forced row-level security with `infra/scripts/verify-restore.sql` (see [Backup and Restore](backup-restore.md#5-restoring)).
- [ ] Set up daily, encrypted backups with `infra/scripts/backup.sh`, and keep a copy of `.env` (`ENVELOPE_MASTER_KEY`, `TIME_CHAIN_KEY`, `WEBHOOK_SECRET_KEY`) separate from them (see [Backup and Restore](backup-restore.md)).
- [ ] Configure outbound SMTP settings to deliver transactional invites, email verification links and password resets. Keep `SMTP_TLS` unset (or `starttls`/`implicit`) for any relay outside this host or private network (see [Outbound mail](#outbound-mail-smtp)).
- [ ] If the API or worker host may only reach the internet through a forward proxy, allow direct outbound HTTPS for webhook deliveries (see [Outbound webhooks](#outbound-webhooks-and-proxies)).
- [ ] Set `WEBHOOK_SECRET_KEY` (`openssl rand -base64 32`, not the same as `ENVELOPE_MASTER_KEY`) for the API and the worker (the bundled compose file passes it to both): the worker signs webhook deliveries with each webhook's sealed secret ([webhooks](webhooks.md)). Do not give the worker `ENVELOPE_MASTER_KEY`.

### API-wide request ceiling

Besides the per-route limits below, every API request counts against a coarse ceiling that stops a runaway script or a flood from one client. A signed-in request (session or personal access token) is counted against its user, from any address; a request without a valid session is counted against its client address (IPv6 per /64, behind `TRUST_PROXY` hops). Over the ceiling the API answers `429 Too Many Requests` (`application/problem+json`, code `RATE_LIMIT_EXCEEDED`) with a `Retry-After` header. `/healthz` and `/readyz` are never limited.

| Variable                      | Default | Meaning                                          |
| ----------------------------- | ------- | ------------------------------------------------ |
| `API_RATE_LIMIT_USER_PER_MIN` | `600`   | Requests per minute per signed-in user           |
| `API_RATE_LIMIT_IP_PER_MIN`   | `300`   | Requests per minute per anonymous client address |

`0` turns that ceiling off. The counters live in each API process's memory and reset every minute, so they cost no database write and keep working while Postgres is down; with several replicas behind a load balancer each replica counts on its own, so a client can make up to that many times the limit. Anonymous traffic from behind one office NAT address (or one IPv6 /64) shares one budget: people opening the sign-in or invitation pages at the same moment from one office may see a retry if they exceed it together, which is unlikely at the default. Signed-in users never share a budget. Set `TRUST_PROXY` correctly, or every client behind your reverse proxy counts as the proxy's address. Requests that carry a session cookie or `Authorization: Bearer` token which does not resolve to a user are also counted per address; once an address reaches `API_RATE_LIMIT_IP_PER_MIN` of those in a minute, its further requests with credentials get `429` before any session or token lookup, so a flood of made-up tokens does not reach the database. Valid credentials never add to that count.

### Invitation rate limits

Invitations (`AUTH-005`) are rate-limited like the other auth endpoints (`AUTH-001`). The limits are fixed in code (`apps/api/src/routes/invitation-rate-limits.ts`); a refused request gets `429 Too Many Requests` (`application/problem+json`, code `RATE_LIMIT_EXCEEDED`) with a `Retry-After` header.

| Request                       | Limit                                                        |
| ----------------------------- | ------------------------------------------------------------ |
| `POST /v1/invitations`        | 30 per hour per user, from any address (each sends an email) |
| `GET /v1/invitations/:token`  | 30 per minute per client address                             |
| `POST /v1/invitations/accept` | 10 per minute per client address                             |
| `POST /v1/invitations/accept` | 5 per 15 minutes per invitation, from any address            |

The per-invitation bucket bounds password guesses against an existing account that an invitation names, even from rotating addresses. Lookup and accept are counted per client address, so people accepting invitations from behind one office NAT share that budget; onboarding more than ten people in the same minute from one address may need a retry.

### Document and import rate limits

Requests that carry or return whole files are capped per signed-in user, from any address, so a script or a loop cannot hold the API's memory. The limits are fixed in code (`apps/api/src/routes/document-rate-limits.ts` and `apps/api/src/routes/employee-import.ts`) and answer like the invitation limits (`429`, `RATE_LIMIT_EXCEEDED`, `Retry-After`). They run after the session check and before the body is read, so an invalid request still counts.

| Request                                   | Limit                                                    |
| ----------------------------------------- | -------------------------------------------------------- |
| `POST /v1/documents`                      | 30 per minute per user                                   |
| `GET /v1/documents/:id/download`          | 120 per minute per user                                  |
| `POST /v1/documents/payslips/bulk`        | 20 per minute per user (up to 100 files each)            |
| `POST /v1/documents/templates/:id/render` | 30 per minute per user, previews and saved renders alike |
| `POST /v1/employees/import`               | 10 per minute per user, dry runs included                |

The web app sends a bulk payslip upload in batches of up to 100 files, once as a dry run and once to publish, so the bulk limit covers checking and publishing about 1 000 payslips within one minute. A run that hits the limit stops with a message saying how many payslips were already published.

### Export and webhook test rate limits

Exports that read a whole data set, and the webhook test that makes an outbound request, are capped the same way: per signed-in user, from any address, after the session check and before the request is validated or permissions are checked (`429`, `RATE_LIMIT_EXCEEDED`, `Retry-After`). The limits are fixed in code, next to each route.

| Request                                                                  | Limit                                         |
| ------------------------------------------------------------------------ | --------------------------------------------- |
| `GET /v1/reports/headcount/export` and `GET /v1/reports/gestoria/export` | 10 per minute per user, both counted together |
| `GET /v1/employees/:id/dsr-export`                                       | 5 per minute per user                         |
| `POST /v1/webhooks/:id/test`                                             | 10 per minute per user                        |

The on-screen headcount report (`GET /v1/reports/headcount`) is not limited. A webhook test refused by the limit sends nothing.

### Request body size

The API refuses an oversized request body with `413 Payload Too Large` (an `application/problem+json` body with the code `PAYLOAD_TOO_LARGE`) before it checks the session or reads the body. The limits are fixed in code (`apps/api/src/middleware/body-limit.ts`):

| Request                            | Limit                                                                                   |
| ---------------------------------- | --------------------------------------------------------------------------------------- |
| `POST /v1/documents`               | 20 MiB + 64 KiB: a 15 MiB file encoded as base64 (4 bytes per 3) plus room for the JSON |
| `POST /v1/documents/:id/versions`  | Same as `POST /v1/documents` (a new version of a document)                              |
| `POST /v1/documents/payslips/bulk` | 50 MiB                                                                                  |
| `POST /v1/employees/import`        | 5 MiB                                                                                   |
| Every other request                | 1 MiB                                                                                   |

The upload limit is derived from the 15 MiB document limit, so the two cannot drift apart. A body sent without `Content-Length` (chunked) is counted while it arrives and refused as soon as it passes the limit. The bundled `infra/compose/Caddyfile.example` also caps `/v1/*` bodies at the proxy (`request_body { max_size 60MB }`), so oversized bodies stop before they reach the API. If you use another proxy, you may set a similar limit; it must not be smaller than 50 MiB, or bulk payslip uploads fail at the proxy.

### Document storage

Uploaded documents are encrypted with the envelope key (`ENVELOPE_MASTER_KEY`) before they are stored, so the storage only ever holds ciphertext. `STORAGE_DRIVER` chooses where:

- `local` (default): files go under `STORAGE_LOCAL_DIR`, the `librehr_storage` volume in the compose file. Back it up with `infra/scripts/backup.sh`.
- `s3`: files go to an S3-compatible bucket (MinIO, Garage, Ceph RGW, or a hosted provider you choose). The API sends requests only to `STORAGE_S3_ENDPOINT`; it never calls any other service.

| Variable                       | Required  | Description                                                                                                      |
| ------------------------------ | --------- | ---------------------------------------------------------------------------------------------------------------- |
| `STORAGE_S3_ENDPOINT`          | with `s3` | `http(s)://` URL of the S3 API, e.g. `http://minio:9000`. Use `https` when the store is not on a private network |
| `STORAGE_S3_BUCKET`            | with `s3` | An existing bucket; the API does not create it                                                                   |
| `STORAGE_S3_ACCESS_KEY_ID`     | with `s3` | Access key with read, write and delete rights on the bucket                                                      |
| `STORAGE_S3_SECRET_ACCESS_KEY` | with `s3` | Its secret; may also come from `STORAGE_S3_SECRET_ACCESS_KEY_FILE` (Docker secrets)                              |
| `STORAGE_S3_REGION`            | no        | Signing region (default `us-east-1`, which MinIO accepts)                                                        |
| `STORAGE_S3_FORCE_PATH_STYLE`  | no        | `true` (default) for `endpoint/bucket/key` URLs, which MinIO needs; `false` for virtual-hosted buckets           |

At start-up the API checks the bucket with the configured keys and refuses to start, logging `S3 storage bucket is not reachable`, when the endpoint, bucket or keys are wrong. Keys are only ever used for the configured endpoint; the API does not read cloud instance metadata or shared credential files.

With `local`, the directory must be writable by the API's non-root user. The image creates `/data/storage` with that owner, so a fresh named volume works. A bind mount or a volume created by hand may be owned by `root`; the API then exits at start with "Storage directory is not writable by the API user" (it logs only the path and the error code). Fix the ownership once with a one-off container:

```bash
docker compose --env-file .env -f infra/compose/docker-compose.yml \
  run --rm --no-deps --user root --entrypoint sh api -c 'chown -R librehr:nodejs /data/storage'
```

Switching drivers does not move existing files: documents uploaded under `local` stay on the volume and are not found under `s3`. Pick the driver before the first upload, or copy the objects across keeping their keys (`orgs/<organization id>/docs/...`) before you switch. With `s3`, `infra/scripts/backup.sh` does not back up the bucket: back it up (or version it) with your object store's tools, and keep the backup together with the matching database dump and keys.

### Malware scan

Every uploaded document (single uploads and each file of a bulk payslip upload) goes through a scan hook before it is encrypted and stored. By default (`MALWARE_SCANNER=none`) the hook accepts every file. To scan with ClamAV, run a clamd you control and point the API at it:

| Variable                     | Default | Description                                                               |
| ---------------------------- | ------- | ------------------------------------------------------------------------- |
| `MALWARE_SCANNER`            | `none`  | `clamav` turns the scan on                                                |
| `MALWARE_SCAN_UNSCANNED_ACK` | `false` | `true` accepts uploads unscanned; production refuses `none` without it    |
| `CLAMAV_HOST`                |         | clamd host, required with `clamav` (e.g. `clamav` on the compose network) |
| `CLAMAV_PORT`                | `3310`  | clamd TCP port                                                            |
| `CLAMAV_TIMEOUT_MS`          | `30000` | Deadline for one file, connection included (1000 to 300000)               |

The API sends cleartext file bytes to clamd with `INSTREAM` before storage encryption. Clamd's TCP socket has no authentication or transport encryption. Keep it on a private network limited to trusted clients and leave its port unpublished. [ClamAV protocol documentation](https://docs.clamav.net/manual/Usage/ClamdProtocol.html)

A compose override can add clamd next to the API.

```yaml
# infra/compose/docker-compose.clamav.yml (your own file)
services:
  clamav:
    image: clamav/clamav:<pinned version>
    restart: unless-stopped
  api:
    environment:
      MALWARE_SCANNER: clamav
      CLAMAV_HOST: clamav
```

Start it with `-f infra/compose/docker-compose.yml -f infra/compose/docker-compose.clamav.yml`. The ClamAV image downloads its signature database from ClamAV's mirrors with `freshclam`; that traffic comes from the clamd container you added, not from LibreHR. clamd needs a minute or two after its first start before it answers. Configure `StreamMaxLength` for the 15 MiB upload limit.

What happens to a file:

- Clean: stored as usual.
- Flagged: refused with `422` and the code `MALWARE_DETECTED` (in a bulk upload the file is listed as `rejected` and the others carry on). Nothing is stored. The audit log gets a `document.malware_rejected` entry with the scanner, the source (`upload` or `bulk_payslips`), and the number of files.
- No verdict (clamd down, timeout, error reply): the upload is refused with `503` and the code `MALWARE_SCAN_UNAVAILABLE` (fail closed), and the API logs `Malware scan failed; upload refused` with a reason code. Files are never stored unscanned while the scan is on.

The scan only applies to new uploads; files stored before it was turned on are not rescanned.

Production refuses to start with `MALWARE_SCANNER=none` unless you also set `MALWARE_SCAN_UNSCANNED_ACK=true` in the environment file, which says that uploads are accepted unscanned. The compose file passes it to the API. Use it only when no clamd runs, and turn on `clamav` as soon as one does.

### Document uploads

Uploads are base64 inside JSON. Before a file is decoded, the API checks the base64 is well formed (standard alphabet, padded, no whitespace; otherwise `400 INVALID_BASE64`) and computes the decoded size from the string length, so a file over 15 MiB is refused (`400 FILE_VALIDATION_ERROR`) without being decoded. After decoding, the API reads the file's first bytes (and, for DOCX, the ZIP directory) to find its real type. A type outside the allowlist (PDF, PNG, JPEG, WebP, DOCX), or content that does not match the declared type (for example a renamed `.txt` sent as `application/pdf`), is refused with `415 Unsupported Media Type` and the code `UNSUPPORTED_MEDIA_TYPE`. Nothing is stored for a refused file. The stored type is always the detected one; aliases such as `image/jpg` are accepted and stored as `image/jpeg`.

A bulk payslip request takes at most 100 files. Filename matching checks the full organization roster, and a file that matches more than one employee remains unpublished. Each file goes through the same checks; a file that fails is listed in the report with the status `rejected` and its reason, counts as unmatched, and is not stored, while the valid files in the same request are processed.

Publishing a second payslip with the same filename creates a separate document and preserves the earlier document's bytes. Use document version history when you intend to replace an existing upload.

The web app applies the same size and type rules before it reads a file, so an oversized or unsupported file is refused in the browser without being sent, and it shows a specific message for each refusal the API returns (413, 415, 429 and file validation errors). For bulk payslips it splits the selected files into several requests, each within the 100-file and 50 MiB limits; the limits it uses come from `@librehr/contracts`, the same package the API reads them from.

Administrators can upload a replacement through `POST /v1/documents/{id}/versions`.
The file passes the same format validation, scan hook and storage encryption
as a new upload. The regular document download serves the latest version.
Administrators can list and download previous versions through the version
API. Replacement and download events are audited with the version number.
Soft-deleting the document hides every version while retention policy still
applies.

### Request logs

The API writes one JSON line per request to stdout (pino; set the level with `LOG_LEVEL`). Each line carries the request id, method, status, duration and the **route template** the request matched, for example `/v1/invitations/:token`, never the raw path: path parameters can be bearer credentials (the invitation token) or record ids. A request that matched no route is logged with the path `unmatched`. Unexpected 500 errors are logged the same way, with only the error class and driver code. As a second safeguard the logger censors any field named `authorization`, `cookie`, `token` or `password` (top level or one level down) as `[redacted]`.

The `instance` field of an error response still echoes the caller's own request path back to the caller. Your reverse proxy keeps its own access log: the bundled Caddyfile does not enable one, but if you turn it on, URLs such as `/invite/<token>` and `/v1/invitations/<token>` will appear in it, so restrict or filter that log.

### Outbound webhooks and proxies

Event deliveries are sent by the **worker** container and test pings by the **API** container ([webhooks guide](webhooks.md)); both apply the same rules. Webhook deliveries only go to public `https://` addresses. The sender resolves the webhook host once, checks every address it resolves to (no loopback, private, link-local or cloud metadata ranges, including their IPv6 and IPv4-mapped forms), and then connects straight to one of those checked addresses. The `Host` header, TLS SNI and certificate check still use the hostname, certificate verification cannot be turned off (`NODE_TLS_REJECT_UNAUTHORIZED` is ignored for webhooks), and redirects are never followed.

By design, webhook delivery **does not use `HTTP_PROXY` / `HTTPS_PROXY`**: a proxy would resolve the hostname again and could reach an address that was never checked. If your network only allows egress through a proxy, open direct outbound HTTPS (port 443) from the API and worker containers to your webhook receivers, or webhook deliveries will fail.

The worker keeps finished deliveries for `WEBHOOK_DELIVERY_RETENTION_DAYS` (default 7, 1 to 90) before purging them.

`WEBHOOKS_ALLOW_PRIVATE=true` (development only, refused in production) also allows `http://` and private addresses; the connection is still pinned to the address resolved before sending.

### Outbound mail (SMTP)

The API (invitations, email verification, password resets) and the worker
(queued email and NOT-001 notices) use the same SMTP settings and the same
transport rules:

- **`SMTP_TLS=starttls`** (the production default on every port but 465): the
  connection must be upgraded with STARTTLS before credentials or mail are
  sent. A relay that does not offer STARTTLS, or an attacker on the path who
  strips the offer, makes every send fail (`ETLS` or a STARTTLS error in the
  logs) instead of falling back to plaintext.
- **`SMTP_TLS=implicit`** (the default on port 465): TLS from the first byte.
- **`SMTP_TLS=none`**: STARTTLS only when offered, otherwise plaintext. This is
  the development default (Mailpit offers no TLS). In production, set it only
  for a relay on the same host or a private network, such as a local Postfix
  container or a Mailpit you run to catch mail; the API and worker log a
  warning at start when it is set. The CI stacks that start the production
  compose file (`infra/scripts/ci/write-smoke-env.sh`) set it for the same
  reason: no TLS relay runs there.

TLS 1.2 or newer is required whenever TLS is used, and the relay's certificate
is verified. A try gives up after 10 seconds without a connection or greeting,
or 30 seconds of silence on an open connection; failed notice emails are
retried with backoff (see [notice email delivery](notice-email-delivery.md)).

### Rotating the encryption key

Every encrypted value and every stored document file names the id of the key
that wrapped it, so you can replace `ENVELOPE_MASTER_KEY` without losing data:

1. Generate a new key (`openssl rand -base64 32`) and back it up with the old one.
2. Move the old key to `ENVELOPE_PREVIOUS_KEYS` under its current id, for
   example `ENVELOPE_PREVIOUS_KEYS=v1:<old key>`.
3. Set `ENVELOPE_MASTER_KEY` to the new key and `ENVELOPE_KEY_ID` to a new id
   (for example `v2`), then restart the API. Webhook signing secrets are not
   under this key (see `WEBHOOK_SECRET_KEY`), so the worker is not involved.

New values and uploads are encrypted under the new key; values and document
files under a previous key keep decrypting. Keep every previous key until all
values and files have been re-encrypted under the active key (step 4); until
then, removing it makes those values, and every payslip, contract or other
document uploaded under it, unreadable.
A key id is 1-32 letters, digits, `.`, `_` or `-`, and a key in the list must
not contain a comma.

4. Re-encrypt the stored values and document files under the new key. Take
   a database backup and a storage backup first, then preview and run the
   rewrap command in the API container (it uses the container's
   `DATABASE_MIGRATION_URL`, the owner role, its keys and its document
   storage settings):

   ```bash
   docker compose --env-file .env -f infra/compose/docker-compose.yml exec api node --import tsx apps/api/src/cli/crypto-rewrap.ts --dry-run
   docker compose --env-file .env -f infra/compose/docker-compose.yml exec api node --import tsx apps/api/src/cli/crypto-rewrap.ts
   ```

   From a source checkout, run `pnpm --filter @librehr/api crypto:rewrap`
   (add `-- --dry-run` to preview) with the same environment.

5. When the run reports `failed: 0` for every column and for
   `document_versions.file`, and prints that everything is under the active
   key, the old key is no longer needed to run LibreHR. Remove it from
   `ENVELOPE_PREVIOUS_KEYS` and restart the API and the worker. Keep a copy
   of the old key, stored as carefully as the active one, for as long as you
   keep database or storage backups taken before the run: restoring one of
   them needs it. If you rotated because the old key leaked, also expire
   those backups (and, on an S3 bucket with versioning, the old object
   versions), since they are still readable with the leaked key.

The command rewrites national ids, IBANs, SSO client secrets and two-factor
secrets that are version 1 envelopes, version 2 envelopes under a key other
than the active one, or legacy plaintext (SSO client secrets and two-factor
secrets written before encryption) as version 2 under the active key. Webhook
signing secrets are sealed with `WEBHOOK_SECRET_KEY`, not the envelope key,
so the command leaves them alone. It then reads every stored
document file: a file sealed under another key is decrypted, checked against
the SHA-256 recorded at upload, written to a new storage key under the active
key, and its version row is moved to the new file before the old file is
deleted. Values and files already current are not touched, so a second run
changes nothing, and a run that is interrupted can simply be started again.
It works one organization at a time under Row-Level Security, then the users'
two-factor secrets, in batches; a value or document saved by the API while it
runs is never overwritten. A download that starts just as its file is moved
can fail once and succeeds when retried. The document pass reads every file
on each run, so on a large instance it takes a while. It logs counts, table
and column names, row ids and document version ids, never values, file names
or contents, and writes one `crypto.rewrap` audit entry with the counts for
each organization (and one for its documents) where it rewrote or failed to
read something. `--dry-run` reads and decrypts everything and writes nothing.

A value or file it cannot decrypt (its key is not configured, it was copied
from another row, the file is missing from storage, or its contents no longer
match the recorded SHA-256) is left unchanged, logged as a warning with its
table, column and row id or its document version id and a code
(`ENVELOPE_AUTH_FAILED`, `FILE_MISSING`, `HASH_MISMATCH`, ...), and makes the
command exit with status 1. Removing a previous key while any value or file
under it remains makes it unreadable for good: find the key it was written
under, or restore the missing file, and run the command again before removing
any previous key.

### Database roles and passwords

LibreHR uses three database roles besides the bootstrap superuser of the
Postgres container, none of them a superuser or `BYPASSRLS`:

| Role             | Connection variable      | Used for                                                         |
| ---------------- | ------------------------ | ---------------------------------------------------------------- |
| `librehr_owner`  | `DATABASE_MIGRATION_URL` | Owns the schema; runs migrations, pg-boss and operator commands  |
| `librehr_app`    | `DATABASE_URL`           | Serves API requests, always bound by Row-Level Security          |
| `librehr_worker` | `WORKER_DATABASE_URL`    | Worker job handlers: `librehr_app` plus a few worker-only grants |

The bundled compose file creates all three from `infra/postgres/init/00-roles.sh`
when the data volume is first created, and builds the URLs from the passwords in
`.env`. In production the worker refuses to start without `WORKER_DATABASE_URL`,
with a development password in it, or with one that connects as the owner, the
pg-boss user, `postgres` or `POSTGRES_USER`; the error names the variable, never
the user or password.

**Without the bundled compose file**, create the roles as the bootstrap
superuser before the first API start: `librehr_owner` (`LOGIN NOSUPERUSER
NOBYPASSRLS`, owner of the database) and `librehr_app` (`LOGIN NOSUPERUSER
NOINHERIT NOBYPASSRLS`), as `00-roles.sh` does. Then create `librehr_worker` with
`infra/scripts/create-worker-role.sh`, with `LIBREHR_WORKER_PASSWORD` set and the
libpq variables (`PGHOST`, `PGUSER`, `PGDATABASE`, ...) pointing at the bootstrap
superuser. The script is idempotent and works before or after the migrations:
whichever runs second applies the worker grants (through
`librehr_grant_worker_privileges()`). If the role was created after the
migrations ran, run it again after every upgrade so the worker gets the grants of
new migrations. Then set:

```text
DATABASE_URL=postgres://librehr_app:<LIBREHR_APP_PASSWORD>@<host>:5432/librehr
DATABASE_MIGRATION_URL=postgres://librehr_owner:<LIBREHR_OWNER_PASSWORD>@<host>:5432/librehr
WORKER_DATABASE_URL=postgres://librehr_worker:<LIBREHR_WORKER_PASSWORD>@<host>:5432/librehr
```

The API needs `DATABASE_URL` and `DATABASE_MIGRATION_URL`; the worker needs
`DATABASE_MIGRATION_URL` (for pg-boss, which owns the `pgboss` schema) and
`WORKER_DATABASE_URL`.

**Changing a role password**, or fixing one that `pnpm run doctor` reports as
accepting the development password (`librehr_dev_password`, from
`.env.example`): choose a new one (`openssl rand -hex 32`) and set it as the
bootstrap superuser with psql's `\password`, which asks twice and sends it
hashed, so it never reaches the server log or your shell history:

```bash
docker compose --env-file .env -f infra/compose/docker-compose.yml exec postgres \
  sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB"'
# at the psql prompt:
\password librehr_app
```

Avoid `ALTER ROLE ... PASSWORD '...'`, which sends the password in clear text
to the server log. Put the new password in `LIBREHR_APP_PASSWORD` (or
`LIBREHR_OWNER_PASSWORD`, `LIBREHR_WORKER_PASSWORD`) and in any database URL
that uses it, then restart `api` and `worker`.

## 2a. Editions and licence key

LibreHR runs as the **Community** edition (AGPL) by default, and every core and legal-compliance feature works without a key. To unlock **Business** features (see [`docs/editions.md`](../editions.md)), set the licence key you received:

```bash
LIBREHR_LICENSE_KEY=eyJ2IjoxLC...signature
```

- The key is verified **offline** against a public key built into LibreHR. The instance never contacts a licence server.
- `GET /v1/edition` shows the active edition. Admins also see the licensee and expiry date.
- If the key is missing, invalid or expired, the API logs a warning (without the key) and runs as Community. Data stored by Business features is kept and comes back when a valid key is set again.
- `LIBREHR_LICENSE_PUBLIC_KEY` exists only for development and testing and is refused when `NODE_ENV=production`.

For development, create a throwaway keypair and key with `pnpm --filter @librehr/ee issue-license -- --generate-keypair <dir>` and then `-- --private-key <dir>/license-private.pem --licensee "Dev" --features sso --expires 2030-01-01T00:00:00Z`. Keep that directory outside the repository.

## 3. Background job data retention

The worker queues jobs in the `pgboss` schema. Job payloads are stored in those
tables until pg-boss deletes them, and email jobs carry personal data: the
recipient address and invitation or password-reset URLs. The worker sets every
queue to:

- **`retentionSeconds` = 7 days**: a job still waiting to run (created or
  retrying) is deleted after 7 days.
- **`deleteAfterSeconds` = 3 days**: a finished job (completed, cancelled or
  failed) is deleted 3 days after it finished. Inspect and re-drive failed
  jobs within that window.

A failed job is retried with exponential backoff before it is marked failed
(`QUEUE_RETRY` in `apps/worker/src/lib/queue-retry.ts`):

- **Per-organization periodic jobs and queued email** (`leave.accrue`,
  `time.close-day`, `retention.enforce`, `retention.sweep-global`,
  `audit.verify-chain`, `email.send`): up to 6 retries starting after about a
  minute and doubling up to an hour, about an hour in total, so a database
  restart or a short SMTP outage does not lose the run.
- **Time exports** (`time.export`): 3 runs in all, 30 seconds to 5 minutes
  apart; the export is then marked failed and the requester told.
- **Sweeps that run every minute or every 15 minutes** (`scheduler.tick`,
  `notice.email.dispatch`, `webhook.dispatch`, `time.export.dispatch`,
  `time.export.cleanup`): no retries; the next run picks up the work.

When a scheduled period still ends `failed` after its retries, a later
scheduler tick sends it again, up to 3 jobs per period, while the period is in
the 2-day catch-up window. Each failure is logged as `job failed` with the
queue and job id.

The worker applies these values at startup, including to queues created by
earlier versions (`QUEUE_RETENTION` in `apps/worker/src/lib/queue-setup.ts`).
Database backups contain whatever job rows existed when they were taken, so
expire backups under your retention policy as well.

### Background export files

Large organization time exports (TIM-006, issue #38) are built by the worker
and stored in the database (the `time_export_files` table), so the API and the
worker need no shared volume and may run on different hosts. A file can be
downloaded by its requester for `TIME_EXPORT_FILE_TTL_HOURS` (default 168,
7 days) and is then deleted; files larger than `TIME_EXPORT_MAX_FILE_MB`
(default 100) fail. Ready files count towards the database size and are in
any backup taken while they exist. They are not encrypted by LibreHR, so keep
the database and its backups on encrypted storage.

### Audit log and autovacuum

The `audit_log` table is append-only for the application, but each entry is
written twice inside the database: inserted without its hash-chain link, then
updated once by the link that runs when its transaction commits (migration
0080). Every audit entry therefore leaves one dead row version, plus dead
index entries, that only `VACUUM` reclaims. Migration 0086 makes autovacuum
process `audit_log` once about 2% of it has changed
(`autovacuum_vacuum_scale_factor = 0.02`, `autovacuum_vacuum_threshold = 1000`)
instead of the Postgres default of 20%. Keep `autovacuum` on (the default). On
a busy instance, check that it keeps up:

```sql
SELECT n_live_tup, n_dead_tup, last_autovacuum
FROM pg_stat_user_tables WHERE relname = 'audit_log';
```

If `n_dead_tup` stays well above 2% of `n_live_tup`, lower the scale factor
further (`ALTER TABLE audit_log SET (autovacuum_vacuum_scale_factor = 0.01)`,
as the table owner) or raise `autovacuum_vacuum_cost_limit` in
`postgresql.conf`. A manual `VACUUM (ANALYZE) audit_log;` is always safe; avoid
`VACUUM FULL` while the API runs, as it locks the table.

The daily `audit.verify-chain` job verifies each organization's audit-log
chain and shows the result on **Settings > Audit log**. To alert on
tampering, watch the worker log for lines with
`"msg":"audit log chain verification finished","status":"tampered"`.

## 4. Upgrading from Postgres 16 to Postgres 18

> [!WARNING]
> This applies to installs deployed from `main` before 2026-11-26 (commit
> `ad9f145`, "run Postgres 18 everywhere"), which ran Postgres 16. LibreHR now
> runs Postgres 18 and stores its data in a **new volume** (`postgres18_data`).
> Any future tagged release runs Postgres 18. Postgres does not
> read the data of an older major version, so your data does not move by
> itself. If you only pull and run `up -d`, LibreHR starts on an **empty
> database** and the API creates a new, empty schema in it. Your old data
> stays in the old volume (`postgres_data`), untouched, but it is not used.
> Follow the steps below instead.

The upgrade is a dump and restore. It needs downtime: plan a few minutes per
gigabyte of data. The commands below run from the repository root and use the
production compose file:

```bash
COMPOSE="docker compose --env-file .env -f infra/compose/docker-compose.yml"
```

1. **Dump everything from the Postgres 16 container.** Do this **before** you
   update your checkout, while the old stack still runs. Stop the
   application first, so nothing writes during the dump:

   ```bash
   $COMPOSE stop web api worker
   umask 077
   $COMPOSE exec -T postgres sh -c 'pg_dumpall -U "$POSTGRES_USER"' > librehr-pg16.sql
   ```

   `pg_dumpall` saves every database and the roles with their password
   hashes. The file holds personal data: keep it readable only by the
   operator, and delete it once the upgrade is done.

   Write down a few row counts to compare later:

   ```bash
   $COMPOSE exec -T postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "SELECT (SELECT count(*) FROM organizations) AS orgs, (SELECT count(*) FROM employees) AS employees, (SELECT count(*) FROM time_events) AS time_events, (SELECT count(*) FROM leave_ledger) AS leave_ledger;"'
   ```

2. **Stop the old stack.** Do **not** pass `-v`: that deletes the volumes.

   ```bash
   $COMPOSE down
   ```

3. **Update the checkout** to a version that runs Postgres 18: the current
   `main`, or the release tag you are upgrading to once releases are published
   (see [upgrading.md](upgrading.md), step 3). It
   changes the image to `postgres:18-alpine` and mounts the new volume at
   `/var/lib/postgresql`.

   ```bash
   git pull origin main
   ```

4. **Start only Postgres.** On the empty volume, the init script creates the
   LibreHR roles and the database again, from the same `.env` passwords.

   ```bash
   $COMPOSE up -d postgres
   $COMPOSE ps postgres   # wait until it reports "healthy"
   ```

5. **Restore the dump.**

   ```bash
   $COMPOSE exec -T postgres sh -c 'psql -U "$POSTGRES_USER" -d postgres' < librehr-pg16.sql
   ```

   A few `already exists` errors are expected: for the bootstrap role,
   `librehr_owner`, `librehr_app` and the `librehr` database, which the init
   script created in step 4. Any other error means the restore is not
   complete. Stop and investigate before you start the application.

6. **Verify.** Run the row counts from step 1 again and compare them. Check
   the server version:

   ```bash
   $COMPOSE exec -T postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -tc "SELECT version();"'
   ```

   Then start the stack and check health:

   ```bash
   $COMPOSE up -d
   curl -f https://hr.example.com/readyz
   $COMPOSE exec -T postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1' < infra/scripts/verify-restore.sql
   ```

   Sign in and open a few employees, time records and leave balances.

7. **Clean up.** Keep the old volume until you are sure. To roll back, check
   out the commit you ran before and start it: it still uses the old volume. When
   you no longer need it, find it with `docker volume ls` (the name ends in
   `postgres_data`) and remove it with `docker volume rm`. Delete
   `librehr-pg16.sql` as well.

**Backups after the upgrade.** `infra/scripts/backup.sh` runs `pg_dump`
inside the `postgres` container, so its version always matches the server.
Take a new backup once the upgrade is done: older archives restore only into
the Postgres version they came from or newer.

**Alternative: `pg_upgrade`.** For large databases, `pg_upgrade` is faster
than a dump and restore. It needs the binaries of both versions in one
place, which the official images do not ship, and it is easier to get
wrong. Postgres 18 also turns on data checksums by default for new
clusters, and `pg_upgrade` needs both clusters to match: initialise the new
cluster with `--no-data-checksums`, or turn checksums on in the old cluster
first with `pg_checksums`. Follow the Postgres documentation for
`pg_upgrade` and take a dump first either way.

## 5. Account operations

### Kiosk devices (shared clock-in tablet)

Use a dedicated kiosk account on every shared device. Do not leave an
administrator signed in on a tablet: anyone who can touch it would have full
HR access.

1. As an administrator open **People > Invite Employee**, choose the role **Kiosk**
   and a last day of access. Use an address you control for the device (for
   example `tablet-warehouse@your-domain`). This needs a signed-in session;
   personal access tokens cannot invite a kiosk.
2. Open the invitation link on the device, set a password, and sign in. The
   device lands on the kiosk screen and has no navigation to anything else.

What a kiosk account can do: open the kiosk screen and register clock
events with an employee's identifier and PIN. The API refuses everything
else for it (directory, leave, documents, reports, settings, audit log,
personal access tokens, approvals) with `403`. It has no employee record, so
it is not counted as headcount, does not appear in time exports and is never
an approver.

Access always has an end date, at most the maximum access period configured
for inspectors (default 90 days, **Settings > Inspector access**). When it passes,
the device's session stops working. To renew, invite the same address again
and accept the invitation on the device with its existing password.

**Settings > Kiosk accounts** (administrators only) lists every kiosk
account and its pending invitations. There you can invite a kiosk, change its
access end date, cancel or resend an invitation, and revoke access. To stop a
device early, for example a lost or stolen tablet, use **Revoke access**: it
ends the account's access and signs it out at once, and also expires any
pending invitation for that address, which could otherwise hand the access
back. Changing the device's password is not enough on its own. Every change
is written to the audit log.

An account that already belongs to an employee of the organization cannot be
turned into a kiosk account. Administrators can still open the kiosk screen
with their own session, as before, which keeps existing installs working; the
dedicated account is the recommended setup.

Failed PINs are counted per employee (five by default), whichever identifier
was typed: id, badge or email.

### Email verification and password reset

Email verification (AUTH-001). The administrator created by the setup wizard
starts with an unverified address and is emailed a confirmation link (valid
24 hours, works once, no sign-in needed to open it, but confirming asks for
the account password, so a link that reached a mistyped address is useless to
whoever received it). Unverified users keep full access and see a banner in
the app with a button that asks for a new link. People who join through an
invitation are verified by accepting it. Verification links older than 30
days are deleted whenever a new one is requested.

Everyone resets their own password from the sign-in page ("Forgot your
password?"): the emailed link expires in 1 hour, works once, signs the
account out everywhere and revokes its personal access tokens, and the reset
is recorded in the audit log of each organization the account belongs to.
Reset links older than 30 days are deleted whenever a new one is requested.
Reset links go only to verified addresses, so an administrator who never
confirmed their address recovers access with the `recover-account` command
below.

Both need `SMTP_HOST` and `APP_URL`. Without them, password reset requests
are accepted but no email is sent, and asking for a verification link
answers 503 `EMAIL_UNAVAILABLE`; the banner then tells the user that the
server cannot send email yet.

### Recover an account

An authorized instance operator can assign a new password from an interactive
terminal after verifying the account owner's identity, for an account that
cannot use the self-service reset (for example an administrator whose address
was never verified). Back up the database first, protect and expire the backup
according to your retention policy, and run the current API image (or rebuild
it from source with the build override). Then run:

```bash
docker compose --env-file .env -f infra/compose/docker-compose.yml exec api node --import tsx apps/api/src/cli/recover-account.ts
```

The command connects with the API container's `DATABASE_MIGRATION_URL`, as
the schema owner (`librehr_owner`), like `crypto-rewrap`: the runtime role
`librehr_app` that serves requests is not allowed to reset accounts, so a
compromised API process cannot use this path. It requires a TTY, asks for the account email (in any case) and confirmation, and reads the
new password twice without echoing it. Do not put the password in a command,
an environment variable, a ticket, or a log. The password must have at least
eight characters. The password update and revocation of all sessions, personal
access tokens in every organization, and outstanding password-reset links occur
in one transaction. Each revoked token produces a `token.revoke` audit entry
in its organization with no named actor. Two-factor settings remain unchanged:
see the next section. Record the recovery authorization in your operator
procedures without storing the password.

The owner role has no `BYPASSRLS`: token deletion and the audit entries run
through `librehr_revoke_user_tokens` and under each organization's row-level
security, as in the API.

### Reset a lost second factor

A member who lost both their authenticator and their recovery codes cannot
sign in, even with the right password. An administrator of their organization
resets it from the member's profile (**Reset two-factor authentication**,
`POST /v1/employees/:id/two-factor/reset`). The member's sessions and personal
access tokens end, `auth.2fa.reset` is audited, and the member signs in with
their password and enrols again (at once if the organization requires 2FA).
An administrator cannot reset their own second factor, nor that of an account
that has any membership in another organization (even one whose access has
expired or ended with a termination, since it can be restored at any time),
because that account's second factor protects the other organization too.
Nor can they reset the only break-glass admin (an admin with two-factor
authentication) of an organization that requires single sign-on: the API
answers `409 SSO_BREAK_GLASS_REQUIRED`.

Those cases, and an organization whose only administrator lost the factor, go
to the instance operator. After verifying the account owner's identity, run:

```bash
docker compose --env-file .env -f infra/compose/docker-compose.yml exec api node --import tsx apps/api/src/cli/reset-two-factor.ts
```

It requires a TTY, asks for the account email and a `YES` confirmation, then
in one transaction turns two-factor authentication off, ends every session and
personal access token of the account, and writes an `auth.2fa.reset` audit
entry with no named actor in each organization the account belongs to. The
password stays as it is; combine it with `recover-account` if both were lost.
Like `recover-account`, it connects as the schema owner with the container's
`DATABASE_MIGRATION_URL`; the runtime role cannot run it.

If the account is the only break-glass admin of an organization that requires
single sign-on, the command refuses and changes nothing: without that admin's
second factor nobody could sign in with a password there if the identity
provider fails. Prefer to have another administrator set up two-factor
authentication, or to turn off **Require SSO** in Settings > Single Sign-On,
and run it again. When nobody can do that (the only admin lost their factor),
run it with `--lift-sso-enforcement`:

```bash
docker compose --env-file .env -f infra/compose/docker-compose.yml exec api node --import tsx apps/api/src/cli/reset-two-factor.ts --lift-sso-enforcement
```

In the same transaction it then turns **Require SSO** off in exactly those
organizations and records a `sso_config.updated` audit entry there (no named
actor, `source: operator_reset_two_factor`). Single sign-on stays configured;
an administrator turns the requirement on again once an admin has set up
two-factor authentication.

### Checking an install with `pnpm doctor`

`pnpm run doctor` is a development tool: it needs a source checkout with its
development dependencies installed (`pnpm install`), and it reads
`DATABASE_URL` and `BETTER_AUTH_SECRET` from the environment of the shell
that runs it. The production compose file publishes no Postgres port, so it
cannot reach a compose deployment's database from the host as is. On a
compose deployment, check row-level security with
`infra/scripts/verify-restore.sql` through `docker compose exec` instead (see
[Backup and Restore](backup-restore.md#5-restoring)). If you want to run
doctor against it anyway, publish the Postgres port to `127.0.0.1` only, for
the duration of the check, and point `DATABASE_URL` at it.
