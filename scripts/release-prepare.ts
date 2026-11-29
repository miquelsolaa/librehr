// `pnpm release:prepare <version> [--date YYYY-MM-DD]`
//
// Prepares the release pull request (docs/guides/releasing.md): sets the one
// product version in every workspace package.json and cuts the Unreleased
// section of CHANGELOG.md. It writes nothing unless every check passes, and it
// never commits, tags or pushes.
import fs from "node:fs";
import path from "node:path";

import {
  cutChangelog,
  ReleaseError,
  requireSemver,
  setPackageVersion,
} from "./release/changelog.js";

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

  for (const file of packageFiles()) {
    const text = fs.readFileSync(path.join(rootDir, file), "utf8");
    writes.set(file, setPackageVersion(text, version, file));
  }

  for (const [file, text] of writes)
    fs.writeFileSync(path.join(rootDir, file), text);
  process.stdout.write(
    `Prepared ${version} (${date}): CHANGELOG.md and ${writes.size - 1} package.json files.\n` +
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
