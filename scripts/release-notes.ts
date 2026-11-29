// `pnpm release:notes <X.Y.Z | Unreleased>`
//
// Prints the CHANGELOG.md section of a version, the body of its GitHub
// Release (.github/workflows/release.yml).
import fs from "node:fs";
import path from "node:path";

import { extractReleaseNotes, ReleaseError } from "./release/changelog.js";

try {
  const [version, ...rest] = process.argv.slice(2);
  if (version === undefined || rest.length > 0) {
    throw new ReleaseError("usage: pnpm release:notes <X.Y.Z | Unreleased>");
  }
  const changelog = fs.readFileSync(
    path.join(process.cwd(), "CHANGELOG.md"),
    "utf8",
  );
  process.stdout.write(extractReleaseNotes(changelog, version));
} catch (error) {
  if (error instanceof ReleaseError) {
    process.stderr.write(`release:notes: ${error.message}\n`);
    process.exit(1);
  }
  throw error;
}
