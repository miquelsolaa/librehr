// `pnpm release:prepare <version> [--date YYYY-MM-DD]`
//
// Prepares the release pull request (docs/guides/releasing.md): sets the one
// product version in every workspace package.json and SECURITY.md, cuts the
// Unreleased section of CHANGELOG.md, then regenerates the OpenAPI document,
// whose version comes from packages/contracts/package.json. It writes nothing
// unless every check passes, and it never commits, tags or pushes.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import {
  cutChangelog,
  ReleaseError,
  requireSemver,
  setPackageVersion,
} from "./release/changelog.js";
import { setSecuritySupportedVersion } from "./release/version-files.js";

const rootDir = process.cwd();
const workspaceDirs = ["apps", "packages", "ee"];

function packageFiles(): string[] {
  const files = ["package.json"];
  for (const dir of workspaceDirs) {
    const absolute = path.join(rootDir, dir);
    if (!fs.existsSync(absolute)) continue; // ee/ is absent in a Community-only checkout
    for (const entry of fs.readdirSync(absolute, { withFileTypes: true })) {
      const file = path.join(dir, entry.name, "package.json");
      if (entry.isDirectory() && fs.existsSync(path.join(rootDir, file)))
        files.push(file);
    }
  }
  return files.sort();
}

function parseArgs(argv: readonly string[]): { version: string; date: string } {
  const args = [...argv];
  let date = new Date().toISOString().slice(0, 10);
  const dateIndex = args.indexOf("--date");
  if (dateIndex !== -1) {
    const value = args[dateIndex + 1];
    if (value === undefined)
      throw new ReleaseError("--date needs a YYYY-MM-DD value");
    date = value;
    args.splice(dateIndex, 2);
  }
  const [version, ...rest] = args;
  if (version === undefined || rest.length > 0) {
    throw new ReleaseError(
      "usage: pnpm release:prepare <X.Y.Z> [--date YYYY-MM-DD]",
    );
  }
  requireSemver(version);
  return { version, date };
}

function main(): void {
  const { version, date } = parseArgs(process.argv.slice(2));
  const writes = new Map<string, string>();

  const changelogPath = "CHANGELOG.md";
  const changelog = fs.readFileSync(path.join(rootDir, changelogPath), "utf8");
  writes.set(changelogPath, cutChangelog(changelog, version, date));

  const packages = packageFiles();
  for (const file of packages) {
    const text = fs.readFileSync(path.join(rootDir, file), "utf8");
    writes.set(file, setPackageVersion(text, version, file));
  }

  const securityPath = "SECURITY.md";
  const security = fs.readFileSync(path.join(rootDir, securityPath), "utf8");
  writes.set(securityPath, setSecuritySupportedVersion(security, version));

  for (const [file, text] of writes)
    fs.writeFileSync(path.join(rootDir, file), text);

  // The generated OpenAPI document and client carry the contracts package
  // version; regenerate them rather than edit generated files.
  const generate = spawnSync("pnpm", ["--silent", "contracts:generate"], {
    cwd: rootDir,
    stdio: "inherit",
  });
  if (generate.status !== 0) {
    throw new ReleaseError(
      "pnpm contracts:generate failed; the other files are already written, fix it and rerun that command",
    );
  }

  process.stdout.write(
    `Prepared ${version} (${date}): CHANGELOG.md, SECURITY.md, ${packages.length} package.json files ` +
      `and the generated OpenAPI document.\n` +
      `Review the diff, then open the release pull request (docs/guides/releasing.md).\n`,
  );
}

try {
  main();
} catch (error) {
  if (error instanceof ReleaseError) {
    process.stderr.write(`release:prepare: ${error.message}\n`);
    process.exit(1);
  }
  throw error;
}
