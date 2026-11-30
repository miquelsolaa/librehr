// Pure text transformations behind `pnpm release:prepare` and
// `pnpm release:notes` (docs/guides/releasing.md). No file or process access
// here, so the tests can check every refusal without touching the repository.

export class ReleaseError extends Error {
  override name = "ReleaseError";
}

export interface SemVer {
  major: number;
  minor: number;
  patch: number;
  prerelease: readonly string[];
}

// SemVer 2.0.0 without build metadata: a `+build` suffix has no meaning for a
// tag or an image tag, so it is refused rather than silently dropped.
const SEMVER =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*))?$/;

/** Parses `X.Y.Z` or `X.Y.Z-pre.N`; returns null for anything else (including a leading `v`). */
export function parseSemver(version: string): SemVer | null {
  const match = SEMVER.exec(version);
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] === undefined ? [] : match[4].split("."),
  };
}

function compareIdentifiers(a: string, b: string): number {
  const aNum = /^\d+$/.test(a);
  const bNum = /^\d+$/.test(b);
  if (aNum && bNum) return Number(a) - Number(b);
  if (aNum) return -1;
  if (bNum) return 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

/** SemVer precedence: negative when a < b, 0 when equal, positive when a > b. */
export function compareSemver(a: SemVer, b: SemVer): number {
  const core = a.major - b.major || a.minor - b.minor || a.patch - b.patch;
  if (core !== 0) return core;
  if (a.prerelease.length === 0 || b.prerelease.length === 0) {
    return b.prerelease.length - a.prerelease.length;
  }
  const length = Math.max(a.prerelease.length, b.prerelease.length);
  for (let i = 0; i < length; i++) {
    const x = a.prerelease[i];
    const y = b.prerelease[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    const diff = compareIdentifiers(x, y);
    if (diff !== 0) return diff;
  }
  return 0;
}

export function requireSemver(version: string): SemVer {
  const parsed = parseSemver(version);
  if (!parsed) {
    throw new ReleaseError(
      `"${version}" is not a release version: use X.Y.Z or X.Y.Z-pre.N, without a leading "v"`,
    );
  }
  return parsed;
}

// A level-2 heading starts a section: `## [Unreleased]`, `## [0.1.0] - 2026-12-01`.
const SECTION_HEADING = /^## \[([^\]]+)\]/;

interface Section {
  label: string;
  /** Index of the heading line. */
  start: number;
  /** Index of the next level-2 heading, or the line count. */
  end: number;
}

function sections(lines: readonly string[]): Section[] {
  const found: Section[] = [];
  lines.forEach((line, index) => {
    if (line.startsWith("## ")) {
      const previous = found.at(-1);
      if (previous) previous.end = index;
      const match = SECTION_HEADING.exec(line);
      // Level-2 headings without brackets (for example the development
      // history) end the previous section but are not versions.
      found.push({ label: match?.[1] ?? "", start: index, end: lines.length });
    }
  });
  return found.filter((section) => section.label !== "");
}

function hasEntries(lines: readonly string[]): boolean {
  return lines.some((line) => line.trim() !== "" && !line.startsWith("#"));
}

/**
 * Renames `## [Unreleased]` to `## [<version>] - <date>` and opens a new, empty
 * Unreleased section above it. Every other byte of the file is kept.
 *
 * @example
 * cutChangelog("# Changelog\n\n## [Unreleased]\n\n- Fix\n", "0.1.0", "2026-12-01")
 * // "# Changelog\n\n## [Unreleased]\n\n## [0.1.0] - 2026-12-01\n\n- Fix\n"
 */
export function cutChangelog(
  text: string,
  version: string,
  date: string,
): string {
  const target = requireSemver(version);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    throw new ReleaseError(`"${date}" is not a YYYY-MM-DD date`);
  }
  const lines = text.split("\n");
  const all = sections(lines);
  const unreleased = all.filter((section) => section.label === "Unreleased");
  if (unreleased.length !== 1 || !unreleased[0]) {
    throw new ReleaseError(
      `CHANGELOG.md must have exactly one "## [Unreleased]" section (found ${unreleased.length})`,
    );
  }
  const section = unreleased[0];
  if (lines[section.start] !== "## [Unreleased]") {
    throw new ReleaseError(
      `unexpected text on the Unreleased heading: "${lines[section.start]}"`,
    );
  }
  if (!hasEntries(lines.slice(section.start + 1, section.end))) {
    throw new ReleaseError(
      "the Unreleased section has no entries; there is nothing to release",
    );
  }
  for (const other of all) {
    if (other.label === "Unreleased") continue;
    const existing = parseSemver(other.label);
    if (!existing) {
      throw new ReleaseError(
        `unexpected section heading "## [${other.label}]" in CHANGELOG.md`,
      );
    }
    if (compareSemver(existing, target) >= 0) {
      throw new ReleaseError(
        `CHANGELOG.md already has ${other.label}; ${version} must be newer than every released version`,
      );
    }
  }
  const before = lines.slice(0, section.start);
  const after = lines.slice(section.start + 1);
  return [
    ...before,
    "## [Unreleased]",
    "",
    `## [${version}] - ${date}`,
    ...after,
  ].join("\n");
}

/**
 * Returns the body of the `## [<version>]` section (or of `## [Unreleased]`
 * when version is "Unreleased"), without its heading and outer blank lines.
 */
export function extractReleaseNotes(text: string, version: string): string {
  if (version !== "Unreleased") requireSemver(version);
  const lines = text.split("\n");
  const section = sections(lines).find(
    (candidate) => candidate.label === version,
  );
  if (!section) {
    throw new ReleaseError(`CHANGELOG.md has no "## [${version}]" section`);
  }
  const body = lines.slice(section.start + 1, section.end);
  while (body.length > 0 && body[0]?.trim() === "") body.shift();
  while (body.length > 0 && body.at(-1)?.trim() === "") body.pop();
  if (!hasEntries(body)) {
    throw new ReleaseError(
      `the "## [${version}]" section of CHANGELOG.md has no entries`,
    );
  }
  return `${body.join("\n")}\n`;
}

/**
 * Sets the top-level `"version"` of a package.json, keeping its formatting.
 * Refuses a file without a top-level version, so a new package cannot be
 * skipped silently.
 */
export function setPackageVersion(
  text: string,
  version: string,
  file: string,
): string {
  requireSemver(version);
  const pattern = /^( {2}"version":\s*")[^"]*(",?)$/m;
  if (!pattern.test(text)) {
    throw new ReleaseError(`${file} has no top-level "version" field`);
  }
  const updated = text.replace(pattern, `$1${version}$2`);
  const parsed: unknown = JSON.parse(updated);
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    (parsed as Record<string, unknown>)["version"] !== version
  ) {
    throw new ReleaseError(`${file}: could not set "version" to ${version}`);
  }
  return updated;
}
