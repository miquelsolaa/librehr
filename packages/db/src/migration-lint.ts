import fs from "node:fs";
import path from "node:path";

/** A pattern that no new migration may contain (decision D12). */
export interface MigrationRule {
  id: "password-literal" | "swallowed-exception";
  pattern: RegExp;
  message: string;
}

export const MIGRATION_RULES: readonly MigrationRule[] = [
  {
    id: "password-literal",
    // PASSWORD followed by a string literal ('...', E'...', $$...$$, $x$...$x$).
    pattern: /\bPASSWORD\s+(?:E?'|\$[A-Za-z_]*\$)/i,
    message:
      "sets a role password from a literal; roles and passwords come from the bootstrap scripts (infra/postgres/init/00-roles.sh), never from migrations",
  },
  {
    id: "swallowed-exception",
    pattern: /\bWHEN\s+(?:[A-Za-z_]+\s+OR\s+)*OTHERS\s+THEN\s+NULL\b/i,
    message:
      "swallows every error with WHEN OTHERS THEN NULL; catch the specific condition (e.g. duplicate_object) or let the migration fail",
  },
];

/**
 * Migrations written before the rule existed. They are never edited
 * (forward-only); docs/security/migrations.md explains how each is
 * superseded. Never add a new entry.
 */
export const GRANDFATHERED: Readonly<Record<string, readonly string[]>> = {
  // Superseded by 0052_runtime_role_grants_reassert.sql.
  "0015_tenant_column_defaults_and_roles.sql": [
    "password-literal",
    "swallowed-exception",
  ],
};

export interface MigrationViolation {
  file: string;
  line: number;
  rule: MigrationRule["id"];
  message: string;
}

/**
 * Blanks out SQL comments (keeping line breaks, so line numbers still match)
 * so that a comment may explain a banned pattern. Best effort: a `--` inside a
 * string literal also starts a "comment", which can only hide a match, never
 * invent one.
 */
export function stripSqlComments(sql: string): string {
  return sql
    .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, " "))
    .replace(/--[^\n]*/g, "");
}

/**
 * Lints the text of one migration file.
 *
 * @example
 * lintMigration("0099_x.sql", "CREATE ROLE r PASSWORD 'x';");
 * // => [{ file: "0099_x.sql", line: 1, rule: "password-literal", ... }]
 */
export function lintMigration(file: string, sql: string): MigrationViolation[] {
  const allowed = GRANDFATHERED[file] ?? [];
  const code = stripSqlComments(sql);
  const violations: MigrationViolation[] = [];
  for (const rule of MIGRATION_RULES) {
    if (allowed.includes(rule.id)) continue;
    const global = new RegExp(rule.pattern.source, `${rule.pattern.flags}g`);
    for (const match of code.matchAll(global)) {
      const line = code.slice(0, match.index).split("\n").length;
      violations.push({ file, line, rule: rule.id, message: rule.message });
    }
  }
  return violations;
}

/** Lints every `.sql` file in a migrations directory. */
export function lintMigrationsDir(dir: string): MigrationViolation[] {
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".sql"))
    .sort()
    .flatMap((file) =>
      lintMigration(file, fs.readFileSync(path.join(dir, file), "utf-8")),
    );
}
