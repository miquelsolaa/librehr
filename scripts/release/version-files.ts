// Version-bearing files outside package.json that `pnpm release:prepare`
// keeps in step with the product version (docs/guides/releasing.md). Pure
// text transformations, like changelog.ts, so the tests need no files.
import { ReleaseError, requireSemver } from "./changelog.js";

/** Files, besides CHANGELOG.md and package.json, that release:prepare rewrites. */
export const VERSION_FILES = ["SECURITY.md"] as const;

// The table under `## Supported Versions`: header, separator, then rows up to
// the first line that is not a table row.
const SUPPORTED_TABLE =
  /(^## Supported Versions\n\n\| *Version *\| *Supported *\|\n\| *-+ *\| *-+ *\|\n)((?:\|.*\|\n)*)/m;

/**
 * Rewrites the supported versions table of SECURITY.md so the minor line of
 * `version` is the only supported one: `1.0.0` and `1.0.0-rc.1` give `1.0.x`.
 *
 * @example setSecuritySupportedVersion(text, "1.0.0") // "| 1.0.x | :white_check_mark: |"
 */
export function setSecuritySupportedVersion(
  text: string,
  version: string,
): string {
  const { major, minor } = requireSemver(version);
  const match = SUPPORTED_TABLE.exec(text);
  if (!match) {
    throw new ReleaseError(
      'SECURITY.md has no "## Supported Versions" table with Version and Supported columns',
    );
  }
  const line = `${major}.${minor}`;
  const rows =
    `| ${`${line}.x`.padEnd(10)} | :white_check_mark: |\n` +
    `| ${`< ${line}`.padEnd(10)} | :x:                |\n`;
  return text.replace(SUPPORTED_TABLE, `$1${rows}`);
}
