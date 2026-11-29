import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PgBoss } from "pg-boss";
import { getTestDatabase, type TestDatabase } from "@librehr/testing";
import { createDatabaseClient, type Sql } from "@librehr/db";
import {
  createHeartbeat,
  touchHeartbeatFile,
  trackQueueRunning,
} from "../src/lib/heartbeat.js";

// NFR-8: the heartbeat against a real Postgres and pg-boss, as the worker
// wires it. The database is made unreachable for the worker's own login role
// (NOLOGIN plus terminated sessions) rather than by stopping the container,
// so the test also works on a shared CI database.
describe("worker heartbeat (NFR-8)", () => {
  const role = "librehr_heartbeat_test";
  const password = "heartbeat_test_password";
  const logger = { info: vi.fn(), warn: vi.fn() };
  let base: TestDatabase;
  let workerSql: Sql;
  let boss: PgBoss;
  let dir: string;
  let file: string;

  // Also clears what an interrupted earlier run left behind on a shared DB.
  const dropRole = async () => {
    await base.sql.unsafe(`DROP SCHEMA IF EXISTS heartbeat_boss CASCADE`);
    const [found] =
      await base.sql`SELECT 1 FROM pg_roles WHERE rolname = ${role}`;
    if (found) {
      await base.sql.unsafe(`DROP OWNED BY ${role}`);
      await base.sql.unsafe(`DROP ROLE ${role}`);
    }
  };

  beforeAll(async () => {
    const database = await getTestDatabase();
    if (!database) throw new Error("Docker is required for the heartbeat test");
    base = database;
    await dropRole();
    await base.sql.unsafe(`CREATE ROLE ${role} LOGIN PASSWORD '${password}'`);
    const [{ db } = { db: "" }] = await base.sql<{ db: string }[]>`
      SELECT current_database() AS db`;
    await base.sql.unsafe(
      `GRANT CONNECT, CREATE ON DATABASE "${db}" TO ${role}`,
    );
    await base.sql.unsafe(`CREATE SCHEMA heartbeat_boss AUTHORIZATION ${role}`);
    const url = new URL(base.adminConnectionString);
    url.username = role;
    url.password = password;
    workerSql = createDatabaseClient(url.toString(), { max: 2 });
    boss = new PgBoss({
      connectionString: url.toString(),
      schema: "heartbeat_boss",
    });
    boss.on("error", () => {});
    await boss.start();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "librehr-heartbeat-int-"));
    file = path.join(dir, "heartbeat");
  }, 120_000);

  afterAll(async () => {
    if (boss) await boss.stop({ graceful: false }).catch(() => {});
    if (workerSql) await workerSql.end({ timeout: 1 }).catch(() => {});
    if (base) {
      await dropRole();
      await base.close();
    }
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  });

  it("writes while the database is up and stops once it is unreachable, then once pg-boss stops", async () => {
    const isQueueRunning = trackQueueRunning(boss);
    const heartbeat = createHeartbeat({
      ping: () => workerSql`SELECT 1`,
      isQueueRunning,
      touch: touchHeartbeatFile(file),
      logger,
      pingTimeoutMs: 5_000,
    });

    await expect(heartbeat.beat()).resolves.toBe(true);
    expect(fs.existsSync(file)).toBe(true);
    const old = new Date(Date.now() - 60_000);
    fs.utimesSync(file, old, old);

    // The database goes away for the worker: its sessions end and it cannot
    // reconnect.
    await base.sql.unsafe(`ALTER ROLE ${role} NOLOGIN`);
    await base.sql`SELECT pg_terminate_backend(pid) FROM pg_stat_activity
      WHERE usename = ${role}`;

    await expect(heartbeat.beat()).resolves.toBe(false);
    // The file was not touched, so its age keeps growing towards unhealthy.
    expect(fs.statSync(file).mtimeMs).toBeCloseTo(old.getTime(), -1);
    const warned = JSON.stringify(logger.warn.mock.calls);
    expect(warned).toContain("database");
    expect(warned).not.toContain(password);

    await base.sql.unsafe(`ALTER ROLE ${role} LOGIN`);
    await expect(heartbeat.beat()).resolves.toBe(true);
    expect(fs.statSync(file).mtimeMs).toBeGreaterThan(old.getTime() + 30_000);

    await boss.stop({ graceful: false });
    await vi.waitFor(() => expect(isQueueRunning()).toBe(false), {
      timeout: 10_000,
    });
    await expect(heartbeat.beat()).resolves.toBe(false);
  }, 60_000);
});
