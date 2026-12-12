import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  WORKER_VERSION_PLACEHOLDER,
  offlineClockVersion,
  stampOfflineClockWorker,
} from "./offline-clock-worker";

const source = `const CACHE = "prefix-" + "${WORKER_VERSION_PLACEHOLDER}";`;

/** The cache name a stamped worker would use. */
const versionIn = (stamped: string) =>
  /"prefix-" \+ "([0-9a-f]{16})"/.exec(stamped)?.[1];

test("the worker gets a version in place of the placeholder", () => {
  const stamped = stampOfflineClockWorker(source, ["client", "style"]);
  assert.ok(!stamped.includes(WORKER_VERSION_PLACEHOLDER));
  assert.match(versionIn(stamped) ?? "", /^[0-9a-f]{16}$/);
});

test("an edited asset changes the version without a manual bump", () => {
  const before = versionIn(
    stampOfflineClockWorker(source, ["client v1", "css"]),
  );
  const after = versionIn(
    stampOfflineClockWorker(source, ["client v2", "css"]),
  );
  assert.notEqual(before, after);
});

test("an edited worker changes the version", () => {
  const edited = `${source}\n// changed`;
  assert.notEqual(
    versionIn(stampOfflineClockWorker(source, ["a"])),
    versionIn(stampOfflineClockWorker(edited, ["a"])),
  );
});

test("the same inputs give the same version on every build", () => {
  assert.equal(
    stampOfflineClockWorker(source, ["a", "b"]),
    stampOfflineClockWorker(source, ["a", "b"]),
  );
});

test("text moving between two assets still changes the version", () => {
  assert.notEqual(
    offlineClockVersion(["ab", "c"]),
    offlineClockVersion(["a", "bc"]),
  );
});

test("a worker without exactly one placeholder is refused", () => {
  assert.throws(() => stampOfflineClockWorker("const CACHE = 1;", []));
  assert.throws(() => stampOfflineClockWorker(source + source, []));
});

test("the real worker source carries the placeholder once", () => {
  const worker = readFileSync(
    new URL("../offline-clock/worker.js", import.meta.url),
    "utf8",
  );
  assert.doesNotThrow(() => stampOfflineClockWorker(worker, []));
});
