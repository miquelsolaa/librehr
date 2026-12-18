// The CI compose stacks (ci.yml, images.yml's release smoke test of the
// published images, nightly-restore-test.yml) start from one generated .env.
// A variable production starts requiring was once added to two of them but
// not to images.yml, which would have failed the first release tag after the
// images were pushed. These checks keep the three on the shared script and
// the script complete.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

const ROOT = path.resolve(import.meta.dirname, "..", "..");
const SCRIPT = "infra/scripts/ci/write-smoke-env.sh";
const WORKFLOWS = [
  ".github/workflows/ci.yml",
  ".github/workflows/images.yml",
  ".github/workflows/nightly-restore-test.yml",
];

function read(file: string): string {
  return fs.readFileSync(path.join(ROOT, file), "utf8");
}

function generate(): Map<string, string> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "smoke-env-"));
  try {
    const file = path.join(dir, "smoke.env");
    execFileSync(
      "bash",
      [SCRIPT, file, "1.2.3", "ghcr.io/example/librehr", "librehr.localhost"],
      { cwd: ROOT, env: { PATH: process.env["PATH"] ?? "" } },
    );
    assert.equal(fs.statSync(file).mode & 0o077, 0, "env file is private");
    const entries = new Map<string, string>();
    for (const line of fs.readFileSync(file, "utf8").split("\n")) {
      if (line === "") continue;
      const at = line.indexOf("=");
      assert.ok(at > 0, `not NAME=value: ${line}`);
      assert.ok(!entries.has(line.slice(0, at)), `duplicate ${line}`);
      entries.set(line.slice(0, at), line.slice(at + 1));
    }
    return entries;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

describe("CI smoke env", () => {
  it("every CI compose workflow writes its env with the shared script", () => {
    for (const workflow of WORKFLOWS) {
      const text = read(workflow);
      assert.ok(
        text.includes(`./${SCRIPT} `),
        `${workflow} must use ${SCRIPT}`,
      );
      // No hand-written secrets or env lines left behind to drift.
      assert.doesNotMatch(text, /openssl rand|MALWARE_SCAN_UNSCANNED_ACK=/);
    }
  });

  it("sets every variable docker-compose.yml requires", () => {
    const env = generate();
    const compose = read("infra/compose/docker-compose.yml")
      .split("\n")
      .filter((line) => !line.trimStart().startsWith("#"))
      .join("\n");
    const required = new Set(
      [...compose.matchAll(/\$\{([A-Z][A-Z0-9_]*):\?/g)].map((m) => m[1]),
    );
    assert.ok(required.size > 5, "found the required variables");
    for (const name of required) {
      assert.ok(env.get(name ?? ""), `${name} is missing or empty`);
    }
  });

  it("acknowledges unscanned uploads, which production refuses to start without", () => {
    const env = generate();
    assert.equal(env.get("MALWARE_SCAN_UNSCANNED_ACK"), "true");
    assert.equal(env.get("LIBREHR_VERSION"), "1.2.3");
    assert.equal(env.get("LIBREHR_IMAGE_PREFIX"), "ghcr.io/example/librehr");
    assert.equal(env.get("APP_URL"), "https://librehr.localhost");
  });

  it("opts the local relay out of STARTTLS, which production requires by default", () => {
    // No TLS relay runs in CI: without SMTP_TLS=none the first mail would
    // fail on the production default (audit 30).
    const env = generate();
    assert.equal(env.get("SMTP_HOST"), "localhost");
    assert.equal(env.get("SMTP_TLS"), "none");
    // ...and the compose file hands it to both services that send mail.
    const compose = read("infra/compose/docker-compose.yml");
    const services = compose.split(/^ {2}(?=[a-z][a-z0-9_-]*:\s*$)/m);
    for (const name of ["api", "worker"]) {
      const block = services.find((part) => part.startsWith(`${name}:`));
      assert.ok(block, `service ${name} exists`);
      assert.match(block, /^\s+SMTP_TLS: \$\{SMTP_TLS:-\}$/m, name);
    }
  });

  it("generates fresh secrets, 32 random bytes for the keys", () => {
    const first = generate();
    const second = generate();
    for (const name of [
      "ENVELOPE_MASTER_KEY",
      "TIME_CHAIN_KEY",
      "WEBHOOK_SECRET_KEY",
    ]) {
      const value = first.get(name) ?? "";
      assert.equal(Buffer.from(value, "base64").length, 32, name);
      assert.notEqual(value, second.get(name), `${name} is not reused`);
    }
  });
});
