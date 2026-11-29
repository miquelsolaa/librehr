import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// ADM-001: authorization goes through can()/permissionScope() over
// ROLE_PERMISSIONS, so custom roles and finer permissions only change one
// table. A route comparing a role name bypasses that table, and the dead
// 'hr'/'hr_admin' branches showed how easily such checks drift.
const ROUTES_DIR = fileURLToPath(new URL("../src/routes", import.meta.url));

// Comparisons against a `.role` value, `[...].includes(x.role)` and
// `switch (x.role)`.
const ROLE_CHECK =
  /\.role\s*[!=]==?|[!=]==?\s*[\w.]+\.role\b|includes\(\s*[\w.]+\.role\s*\)|switch\s*\(\s*[\w.]+\.role\b/g;

/**
 * Files allowed to keep role-name comparisons, with the exact count. The
 * count is exact so that removing a check also shrinks this list.
 */
const ALLOWED: Record<string, { count: number; reason: string }> = {
  "edition.ts": { count: 1, reason: "display only: which edition panel" },
  "time.ts": { count: 1, reason: "auditor read-only branch (TIM-008)" },
  "invitations.ts": {
    count: 2,
    reason: "compares the invitation's role, not the caller's",
  },
  "reports.ts": { count: 2, reason: "owned by the reports-docs area" },
  // Auth-sensitive checks converted in the next sec-authz PR (ask-first).
  "sso-stored-config.ts": { count: 3, reason: "pending: SSO config authz" },
  "employees.ts": { count: 2, reason: "pending: kiosk PIN authz" },
  "employee-import.ts": { count: 1, reason: "pending: employee import" },
  "dsr.ts": { count: 1, reason: "pending: DSR export (ADM-004)" },
};

function routeFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return routeFiles(path);
    return entry.name.endsWith(".ts") ? [path] : [];
  });
}

function roleChecks(): Map<string, number> {
  const counts = new Map<string, number>();
  for (const file of routeFiles(ROUTES_DIR)) {
    const source = readFileSync(file, "utf8");
    const matches = source.match(ROLE_CHECK)?.length ?? 0;
    if (matches > 0) {
      counts.set(file.slice(ROUTES_DIR.length + 1), matches);
    }
  }
  return counts;
}

describe("route authorization uses permissions, not role names", () => {
  it("has no role-name comparisons outside the allowlist", () => {
    const found = Object.fromEntries(roleChecks());
    const expected = Object.fromEntries(
      Object.entries(ALLOWED).map(([file, { count }]) => [file, count]),
    );
    expect(found).toEqual(expected);
  });

  it("never mentions the nonexistent roles 'hr' or 'hr_admin'", () => {
    const offenders = routeFiles(ROUTES_DIR).filter((file) =>
      /["'](hr|hr_admin)["']/.test(readFileSync(file, "utf8")),
    );
    const pending = new Set(["sso-stored-config.ts", "employees.ts"]);
    expect(
      offenders
        .map((f) => f.slice(ROUTES_DIR.length + 1))
        .filter((f) => !pending.has(f)),
    ).toEqual([]);
  });
});
