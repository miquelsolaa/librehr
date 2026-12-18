# Job scheduler

The worker runs the periodic jobs of every organization on its own: no
external cron and no extra service. The schedule is stored in pg-boss, in the
same database as everything else.

## What runs when

A dispatcher job, `scheduler.tick`, runs on a cron (every 15 minutes by
default, in UTC). Each tick lists the organizations and, for each one, enqueues
the jobs that are due in its local time:

| Job                  | Period     | Due once                                  | Payload                                               |
| -------------------- | ---------- | ----------------------------------------- | ----------------------------------------------------- |
| `time.close-day`     | each day   | that day has ended (local midnight+grace) | `{ organizationId, closeDate }`                       |
| `audit.verify-chain` | each day   | that day has ended                        | `{ organizationId, runDate }`                         |
| `retention.enforce`  | each day   | that day has ended                        | `{ organizationId, runDate }`                         |
| `leave.accrue`       | each month | the month's last day has ended            | `{ organizationId, runDate }` (last day of the month) |

`audit.verify-chain` verifies the organization's time-record chains (TIM-002)
and its audit-log hash chain (ADM-002) in batches, without blocking writes,
and records each result in the audit log; **Settings → Audit log** and
`GET /v1/audit/chain-status` show the newest audit-log result. A break is
logged at error level: alert on worker log lines with
`"msg":"audit log chain verification finished","status":"tampered"`.

Administrators can open **Settings → Retention** to review the last run and
set the periods used for subsequent reporting. The audit entry records
period changes. The worker's enforcement controls remain separate and
subject to the compliance review in [COMPLIANCE.md](../../COMPLIANCE.md).

When `retention.enforce` is scheduled, each tick also enqueues the
instance-wide `retention.sweep-global` (`{ runDate }`, the current UTC day)
once per UTC day, not per organization. It deletes password reset links older
than 30 days.

`leave.accrue` is **opt-in**: it runs only when `SCHEDULER_JOBS` lists it.
Besides the month's accrual it credits `upfront` policies for the month that
starts and closes the previous leave year in its January run
([leave accrual](leave-accrual.md#year-end-carry-over-forfeit-and-expiry-issue-116)),
so all of these are opt-in through the same setting. The close carries the
whole balance over unless a policy also opts in to `carryover_enforced`;
only then are days forfeited or expired.

Its first run writes the year-to-date accrual minus earlier `accrual`
entries but does not subtract manual `adjustment` entries, so on an install whose
balances were kept right by hand it could credit days twice. Review the ledger
([upgrading](upgrading.md#job-scheduler-migration-0035)) before enabling it:

```bash
SCHEDULER_JOBS=time.close-day,audit.verify-chain,retention.enforce,leave.accrue
```

"Local" means every time zone the organization uses: its own and those of its
locations. A day is closed only once it has ended in all of them, so with a
Madrid office and a Canary Islands location, close-day for a date runs after
00:30 in the Canaries (01:30 in Madrid), not before.

The grace (`SCHEDULER_GRACE_MINUTES`, default 30) is elapsed time after local
midnight, so it also holds on the 23 and 25 hour days of a DST change.

## Duplicates and catch-up

- Each job is keyed by its singleton key (`<organizationId>:<date>`). A tick
  skips a period that pg-boss still holds in any state other than
  `cancelled`, and the queues' `exclusive` policy rejects a concurrent
  duplicate. Ticks are therefore safe to repeat, and every handler is
  idempotent as well.
- Each tick looks back over the **last 2 closed local days**. If the worker
  was down, the first tick after it comes back (pg-boss sends one tick for
  the missed occurrences) enqueues what fell due in those 2 days, including
  the previous month's accrual if the month ended in that window.
- The window is shorter than the 3 days pg-boss keeps finished jobs
  ([job data retention](self-hosting.md#3-background-job-data-retention)),
  which is what keeps a completed period from being enqueued again.
- After a longer outage, older periods are not enqueued automatically. Leave
  accrual catches up by itself (each run accrues the year to date; a missed
  December is settled by the January run), and expiries by the next run,
  but the year-end close only runs in the January run (`runDate` in
  January): if that one is missed, enqueue it by hand. Enqueue a missed
  period by hand with
  the same payload, for example from the worker container:

  ```bash
  docker compose --env-file .env -f infra/compose/docker-compose.yml run --rm -w /app/apps/worker worker \
    node --input-type=module -e "import { PgBoss } from 'pg-boss'; const b = new PgBoss({ connectionString: process.env.DATABASE_MIGRATION_URL, schema: 'pgboss' }); await b.start(); await b.send(process.argv[1], JSON.parse(process.argv[2]), { singletonKey: process.argv[3] }); await b.stop();" \
    leave.accrue '{"organizationId":"<org id>","runDate":"2026-12-31"}' '<org id>:2026-12-31'
  ```

To re-run a period on purpose, cancel or delete its old job first; otherwise
the next tick leaves it alone.

## Listing organizations

The tick reads the organization list through the SQL function
`librehr_scheduler_organizations()` (migration 0035). It returns only
`(organization_id, timezone)`, is `SECURITY DEFINER` with a pinned
`search_path`, and only `librehr_worker`, the role the worker's job handlers
use (migration 0051), and `librehr_owner` may call it; the API's
`librehr_app` role and `PUBLIC` may not. It does not by itself hide
tenant ids: `organizations` has no Row-Level Security and `librehr_app` can
read it directly. It is the scheduler's one narrow read without a tenant
context. Everything else the scheduler and the jobs read goes through
`withTenant` and Row-Level Security. The worker's handlers must therefore
connect as `librehr_worker` (`WORKER_DATABASE_URL`), as the bundled compose
file does; as `librehr_app` every tick fails with `permission denied`. pg-boss
itself connects as `librehr_owner` (`DATABASE_MIGRATION_URL`).

## Configuration

| Variable                  | Default         | Meaning                                                                                    |
| ------------------------- | --------------- | ------------------------------------------------------------------------------------------ |
| `SCHEDULER_ENABLED`       | `true`          | `false` removes the stored tick schedule at worker start                                   |
| `SCHEDULER_TICK_CRON`     | `*/15 * * * *`  | Five-field cron, in UTC, of the dispatcher tick; at least once a day                       |
| `SCHEDULER_GRACE_MINUTES` | `30`            | Minutes after local midnight before a day counts as closed (0 to 720)                      |
| `SCHEDULER_JOBS`          | all but accrual | Comma-separated subset of the four jobs above; empty means every job except `leave.accrue` |

Invalid values stop the worker at startup, including a tick cron with gaps of
more than 24 hours (periods older than the catch-up window would be lost).
Every worker instance installs the schedule and the last one to start wins,
so give every instance the same `SCHEDULER_*` values; pg-boss sends one tick
per occurrence however many instances run. A tick that reaches a worker with
`SCHEDULER_ENABLED=false` does nothing.

## Background time exports

Besides the tick, the worker installs two more schedules for TIM-006
background exports (issue #38, [ADR 0009](../adr/0009-background-time-exports.md)).
They do not depend on `SCHEDULER_ENABLED`, so disabling the tick never strands
a requested export:

- `time.export.dispatch`, every minute: lists queued `time_exports` rows
  through `librehr_queued_time_exports()` (migration 0045; like
  `librehr_scheduler_organizations()`, only `librehr_worker` and
  `librehr_owner` may call it) and enqueues `time.export` with
  `{ organizationId, exportId }`. A new export therefore starts within about
  a minute.
- `time.export.cleanup`, every hour: deletes stored files older than
  `TIME_EXPORT_FILE_TTL_HOURS` (default 168) and marks their rows `expired`,
  and fails exports stuck in `running` for more than 4 hours
  (`EXPORT_STALLED`), notifying their requesters. The rows and audit entries
  are kept.

A `time.export` job expires in pg-boss after 1 hour instead of the default
15 minutes, so a slow export is not started again while it still runs; a run
whose worker died is re-driven after that hour, three runs at most.

## Worker health check

The worker has no HTTP port, so its container health check follows a
heartbeat instead of an endpoint. Every 30 seconds the worker runs `SELECT 1`
on its database pool (10 second timeout) and checks that pg-boss has not
stopped; when both pass it touches a heartbeat file (`src/lib/heartbeat.ts`).
The first heartbeat is written once every queue is registered. The Docker
`HEALTHCHECK` runs `node apps/worker/healthcheck.mjs`, which only checks that
the file is less than 90 seconds old: it opens no database connection and does
not load tsx.

A worker that loses its database therefore turns `unhealthy` within about
three minutes (the heartbeat goes stale after 90 seconds, then Docker waits
for three failed probes 30 seconds apart). It logs one warning when the
heartbeat starts failing, with a reason (`database`, `queue` or
`heartbeat_file`) and an error code only, and one line when it recovers.
Docker does not restart an unhealthy container by itself; use
`docker compose ps` or your monitoring to act on it. The CI compose smoke test
stops Postgres and requires the worker to turn unhealthy.

| Variable                | Default                                                      | Meaning                                                               |
| ----------------------- | ------------------------------------------------------------ | --------------------------------------------------------------------- |
| `WORKER_HEARTBEAT_FILE` | `librehr-worker-heartbeat` in the OS temp directory (`/tmp`) | File the worker touches and the health check reads; set both the same |

The process starts from `src/main.ts`; importing `src/index.ts` starts
nothing.

## Known limitations

- **`retention.enforce` reports unless two switches are on (ADM-005).** Each
  run counts the rows past their retention period per category and writes
  one `retention.run` audit entry with the counts. It deletes or anonymises
  a category only when the instance sets `RETENTION_ENFORCEMENT_ENABLED=true`
  and the organization enabled enforcement for that category; both are off
  by default, and a payload with `dryRun: true` never enforces (see
  `COMPLIANCE.md` §5). The default periods are pending counsel (issue #32).
- **Monthly and daily accrual is credited after the month.** `leave.accrue`
  runs once a month has ended, so `monthly` and `daily` credits arrive just
  after the month they are for. `upfront` policies are credited by the same
  run for the month that starts, so the year's allowance is there on
  1 January (issue #129).
- **The year-end close waits for the January run.** It runs once January
  has ended, so that December changes recorded in January are settled
  first; until then the previous year's balance is not capped.
- A tick logs organization ids and counts only. An organization whose time
  zone is invalid is skipped and logged by id (the log message is
  `scheduler skipped an organization`); the others still run.
