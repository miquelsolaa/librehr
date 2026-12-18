import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  compareSemver,
  cutChangelog,
  extractReleaseNotes,
  parseSemver,
  ReleaseError,
  requireSemver,
  setPackageVersion,
} from "./changelog.js";

const UNRELEASED_BODY = [
  "### Added",
  "",
  "- **Thing (`ORG-001`):** keeps `code`, trailing spaces  ",
  "  - nested item",
  "",
  "### Fixed",
  "",
  "- A fix.",
].join("\n");

const CHANGELOG = [
  "# Changelog",
  "",
  "Intro text.",
  "",
  "## [Unreleased]",
  "",
  UNRELEASED_BODY,
  "",
  "## [0.1.0] - 2026-12-01",
  "",
  "### Added",
  "",
  "- First release.",
  "",
].join("\n");

describe("parseSemver / compareSemver", () => {
  it("accepts release and pre-release versions", () => {
    assert.deepEqual(parseSemver("0.1.0"), {
      major: 0,
      minor: 1,
      patch: 0,
      prerelease: [],
    });
    assert.deepEqual(parseSemver("1.0.0-rc.1")?.prerelease, ["rc", "1"]);
  });

  it("refuses anything that is not plain semver", () => {
    for (const bad of [
      "v0.1.0",
      "0.1",
      "01.0.0",
      "1.0.0+build.1",
      "1.0.0-",
      "latest",
      "",
    ]) {
      assert.equal(parseSemver(bad), null, bad);
      assert.throws(() => requireSemver(bad), ReleaseError, bad);
    }
  });

  it("orders versions by semver precedence", () => {
    const ordered = [
      "0.1.0",
      "0.2.0-alpha",
      "0.2.0-alpha.1",
      "0.2.0-alpha.beta",
      "0.2.0-rc.2",
      "0.2.0-rc.10",
      "0.2.0",
      "0.10.0",
      "1.0.0",
    ];
    for (let i = 1; i < ordered.length; i++) {
      const lower = requireSemver(ordered[i - 1] ?? "");
      const higher = requireSemver(ordered[i] ?? "");
      assert.ok(
        compareSemver(lower, higher) < 0,
        `${ordered[i - 1]} < ${ordered[i]}`,
      );
      assert.ok(
        compareSemver(higher, lower) > 0,
        `${ordered[i]} > ${ordered[i - 1]}`,
      );
    }
    assert.equal(
      compareSemver(requireSemver("1.2.3"), requireSemver("1.2.3")),
      0,
    );
  });
});

describe("cutChangelog", () => {
  it("renames Unreleased, opens a new one and keeps the content byte for byte", () => {
    const cut = cutChangelog(CHANGELOG, "0.2.0", "2027-01-15");
    const expected = CHANGELOG.replace(
      "## [Unreleased]\n",
      "## [Unreleased]\n\n## [0.2.0] - 2027-01-15\n",
    );
    assert.equal(cut, expected);
    assert.equal(extractReleaseNotes(cut, "0.2.0"), `${UNRELEASED_BODY}\n`);
  });

  it("leaves an Unreleased section that the next cut refuses as empty", () => {
    const cut = cutChangelog(CHANGELOG, "0.2.0", "2027-01-15");
    assert.throws(() => cutChangelog(cut, "0.3.0", "2027-02-01"), /no entries/);
  });

  it("refuses an Unreleased section with headings but no entries", () => {
    const empty =
      "# Changelog\n\n## [Unreleased]\n\n### Added\n\n### Fixed\n\n## [0.1.0] - 2026-12-01\n\n- x\n";
    assert.throws(
      () => cutChangelog(empty, "0.2.0", "2027-01-15"),
      /no entries/,
    );
  });

  it("refuses a version that is not semver or not newer than every release", () => {
    assert.throws(
      () => cutChangelog(CHANGELOG, "v0.2.0", "2027-01-15"),
      /not a release version/,
    );
    assert.throws(
      () => cutChangelog(CHANGELOG, "0.2", "2027-01-15"),
      /not a release version/,
    );
    assert.throws(
      () => cutChangelog(CHANGELOG, "0.1.0", "2027-01-15"),
      /already has 0.1.0/,
    );
    assert.throws(
      () => cutChangelog(CHANGELOG, "0.1.0-rc.1", "2027-01-15"),
      /already has 0.1.0/,
    );
  });

  it("refuses a malformed date and a missing or duplicated Unreleased section", () => {
    assert.throws(
      () => cutChangelog(CHANGELOG, "0.2.0", "15/01/2027"),
      /YYYY-MM-DD/,
    );
    const none = CHANGELOG.replace("## [Unreleased]", "## Unreleased");
    assert.throws(
      () => cutChangelog(none, "0.2.0", "2027-01-15"),
      /exactly one/,
    );
    const twice = `${CHANGELOG}\n## [Unreleased]\n\n- again\n`;
    assert.throws(
      () => cutChangelog(twice, "0.2.0", "2027-01-15"),
      /exactly one/,
    );
  });

  it("does not treat unbracketed level-2 headings as versions", () => {
    const withHistory = `${CHANGELOG}\n## Development milestones\n\n### Milestone 1.2.0 (2026-11-02)\n\n- old\n`;
    const cut = cutChangelog(withHistory, "0.2.0", "2027-01-15");
    assert.ok(
      cut.endsWith(
        "## Development milestones\n\n### Milestone 1.2.0 (2026-11-02)\n\n- old\n",
      ),
    );
  });
});

describe("extractReleaseNotes", () => {
  it("returns the section body without the heading or outer blank lines", () => {
    assert.equal(
      extractReleaseNotes(CHANGELOG, "0.1.0"),
      "### Added\n\n- First release.\n",
    );
    assert.equal(
      extractReleaseNotes(CHANGELOG, "Unreleased"),
      `${UNRELEASED_BODY}\n`,
    );
  });

  it("stops at an unbracketed level-2 heading", () => {
    const withHistory = `${CHANGELOG}\n## Development milestones\n\n- old\n`;
    assert.equal(
      extractReleaseNotes(withHistory, "0.1.0"),
      "### Added\n\n- First release.\n",
    );
  });

  it("keeps every group, including Known limitations and Upgrade notes", () => {
    // The GitHub Release body is this output (release.yml); the v1.0 council
    // requires the disclaimer and accepted limitations to reach it (D-0).
    const body = [
      "### Fixed",
      "",
      "- A fix.",
      "",
      "### Known limitations",
      "",
      "- **No independent review:** see [the council](https://example.invalid).",
      "",
      "### Upgrade notes",
      "",
      "- Set a variable.",
    ].join("\n");
    const text = `# Changelog\n\n## [1.0.0] - 2026-12-20\n\n${body}\n\n## [0.1.0] - 2026-12-01\n\n- First.\n`;
    assert.equal(extractReleaseNotes(text, "1.0.0"), `${body}\n`);
  });

  it("refuses a missing or empty section", () => {
    assert.throws(
      () => extractReleaseNotes(CHANGELOG, "9.9.9"),
      /no "## \[9.9.9\]" section/,
    );
    assert.throws(
      () => extractReleaseNotes(CHANGELOG, "v0.1.0"),
      /not a release version/,
    );
    const empty =
      "# Changelog\n\n## [Unreleased]\n\n## [0.1.0] - 2026-12-01\n\n- x\n";
    assert.throws(() => extractReleaseNotes(empty, "Unreleased"), /no entries/);
  });
});

describe("setPackageVersion", () => {
  const pkg =
    '{\n  "name": "@librehr/core",\n  "version": "0.1.0",\n  "private": true,\n  "dependencies": {\n    "x": "1.0.0"\n  }\n}\n';

  it("changes only the top-level version", () => {
    assert.equal(
      setPackageVersion(pkg, "0.2.0-rc.1", "core"),
      pkg.replace('"version": "0.1.0"', '"version": "0.2.0-rc.1"'),
    );
  });

  it("ignores nested version keys and refuses a file without a top-level version", () => {
    const nested =
      '{\n  "name": "x",\n  "engines": {\n    "version": "1.0.0"\n  }\n}\n';
    assert.throws(
      () => setPackageVersion(nested, "0.2.0", "x/package.json"),
      /no top-level "version"/,
    );
  });

  it("refuses a version that is not semver", () => {
    assert.throws(
      () => setPackageVersion(pkg, "0.2", "core"),
      /not a release version/,
    );
  });
});
