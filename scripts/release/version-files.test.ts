import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { ReleaseError } from "./changelog.js";
import { setSecuritySupportedVersion } from "./version-files.js";

const SECURITY = [
  "# Security Policy",
  "",
  "## Supported Versions",
  "",
  "| Version    | Supported          |",
  "| ---------- | ------------------ |",
  "| 0.1.x (M0) | :white_check_mark: |",
  "",
  "## Reporting a Vulnerability",
  "",
  "Text.",
  "",
].join("\n");

describe("setSecuritySupportedVersion", () => {
  it("lists the released minor line as the only supported one", () => {
    const updated = setSecuritySupportedVersion(SECURITY, "1.0.0");
    assert.match(updated, /^\| 1\.0\.x +\| :white_check_mark: \|$/m);
    assert.match(updated, /^\| < 1\.0 +\| :x: +\|$/m);
    assert.doesNotMatch(updated, /0\.1\.x/);
    // Everything outside the table is kept.
    assert.ok(
      updated.startsWith("# Security Policy\n\n## Supported Versions\n"),
    );
    assert.ok(updated.endsWith("## Reporting a Vulnerability\n\nText.\n"));
  });

  it("uses the minor line of a patch or pre-release version", () => {
    assert.match(
      setSecuritySupportedVersion(SECURITY, "1.2.3"),
      /^\| 1\.2\.x .*:white_check_mark:/m,
    );
    assert.match(
      setSecuritySupportedVersion(SECURITY, "1.0.0-rc.1"),
      /^\| 1\.0\.x .*:white_check_mark:/m,
    );
  });

  it("is idempotent", () => {
    const once = setSecuritySupportedVersion(SECURITY, "1.0.0");
    assert.equal(setSecuritySupportedVersion(once, "1.0.0"), once);
  });

  it("refuses a file without the supported versions table", () => {
    assert.throws(
      () => setSecuritySupportedVersion("# Security\n\nNo table.\n", "1.0.0"),
      ReleaseError,
    );
  });

  it("refuses an invalid version", () => {
    assert.throws(
      () => setSecuritySupportedVersion(SECURITY, "v1.0.0"),
      ReleaseError,
    );
  });
});
