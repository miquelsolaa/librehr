// Docker HEALTHCHECK for the worker (NFR-8). The worker touches a heartbeat
// file after each successful check of Postgres and pg-boss
// (src/lib/heartbeat.ts); this probe only reads the file's age, so it needs
// no tsx and opens no database connection. Keep MAX_AGE_MS and the default
// path in sync with src/lib/heartbeat.ts (test/heartbeat.test.ts checks it).
import { statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";

const MAX_AGE_MS = 90_000;
const file =
  process.env.WORKER_HEARTBEAT_FILE ||
  path.join(os.tmpdir(), "librehr-worker-heartbeat");

let mtimeMs;
try {
  mtimeMs = statSync(file).mtimeMs;
} catch {
  process.stderr.write("worker heartbeat file missing\n");
  process.exit(1);
}

const ageMs = Date.now() - mtimeMs;
if (ageMs < MAX_AGE_MS) process.exit(0);
process.stderr.write(
  `worker heartbeat is ${Math.round(ageMs / 1000)} s old (limit ${MAX_AGE_MS / 1000} s)\n`,
);
process.exit(1);
