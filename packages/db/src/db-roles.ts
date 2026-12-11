/**
 * Database role checks shared by the API and the worker. The URL checks do no
 * I/O (the environment loaders call them); {@link assertRuntimeRole} asks the
 * server at boot, because a role's name says nothing about its attributes.
 */
import type { ReservedSql, Sql } from "postgres";

/**
 * Roles that must never serve requests or run job handlers: the
 * migration/owner role and the usual name of the bootstrap superuser. Runtime
 * roles (librehr_app, librehr_worker) are NOBYPASSRLS, so RLS applies to them.
 */
export const NON_RUNTIME_DB_USERS: readonly string[] = [
  "librehr_owner",
  "postgres",
];

/** The URL's user name, or null when it does not parse as a Postgres URL. */
export function databaseUser(url: string): string | null {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
      return null;
    }
    return decodeURIComponent(parsed.username);
  } catch {
    return null;
  }
}

export interface NonRuntimeUserOptions {
  /** URLs of privileged connections (migrations, pg-boss): their users are forbidden too. */
  privilegedUrls?: readonly (string | undefined)[];
  /** POSTGRES_USER, the bootstrap superuser of the Postgres container. */
  postgresUser?: string | undefined;
}

/**
 * true when `url` connects as the owner, the bootstrap superuser, or the user
 * of one of `privilegedUrls`. Callers must not echo the user name in errors.
 *
 * @example
 * connectsAsNonRuntimeUser("postgres://librehr_owner:x@db/librehr"); // true
 * connectsAsNonRuntimeUser("postgres://librehr_worker:x@db/librehr", {
 *   privilegedUrls: ["postgres://librehr_owner:y@db/librehr"],
 * }); // false
 */
export function connectsAsNonRuntimeUser(
  url: string,
  options: NonRuntimeUserOptions = {},
): boolean {
  const user = databaseUser(url);
  if (user === null) return false;
  const forbidden = new Set(NON_RUNTIME_DB_USERS);
  if (options.postgresUser) forbidden.add(options.postgresUser);
  for (const privileged of options.privilegedUrls ?? []) {
    const privilegedUser = privileged ? databaseUser(privileged) : null;
    if (privilegedUser) forbidden.add(privilegedUser);
  }
  return forbidden.has(user);
}

/** Attributes of the connected role that let it ignore row-level security. */
export interface RolePrivileges {
  superuser: boolean;
  bypassRls: boolean;
}

/**
 * Reads the connected role's attributes from `pg_roles`. null when the row
 * cannot be read, which callers must treat as privileged (fail closed).
 */
export async function currentRolePrivileges(
  sql: Sql | ReservedSql,
): Promise<RolePrivileges | null> {
  const [row] = await sql<{ superuser: boolean; bypassRls: boolean }[]>`
    SELECT rolsuper AS "superuser", rolbypassrls AS "bypassRls"
    FROM pg_catalog.pg_roles
    WHERE rolname = current_user`;
  if (
    !row ||
    typeof row.superuser !== "boolean" ||
    typeof row.bypassRls !== "boolean"
  ) {
    return null;
  }
  return { superuser: row.superuser, bypassRls: row.bypassRls };
}

/** Thrown when a runtime connection would bypass row-level security. */
export class PrivilegedRuntimeRoleError extends Error {
  constructor(variable: string, expectedRole: string) {
    // Never echo the connected user name: name the variable and the fix.
    super(
      `${variable} connects as a role with SUPERUSER or BYPASSRLS (or its attributes could not be read), so row-level security would not apply to any tenant. ` +
        `Point ${variable} at the runtime role ${expectedRole} (NOSUPERUSER NOBYPASSRLS, created by infra/postgres/init/00-roles.sh); ` +
        `the bootstrap superuser (POSTGRES_USER) is only for the init script. See docs/guides/self-hosting.md.`,
    );
    this.name = "PrivilegedRuntimeRoleError";
  }
}

/**
 * Refuses a runtime connection whose role is a superuser or has BYPASSRLS,
 * whatever its name. The name check in the environment loaders stays as the
 * fast first line; this one catches a bootstrap superuser with any name
 * (the shipped compose file's default is `librehr`).
 *
 * @example
 * const sql = postgres(env.DATABASE_URL);
 * await assertRuntimeRole(sql, {
 *   variable: "DATABASE_URL",
 *   expectedRole: "librehr_app",
 * }); // throws PrivilegedRuntimeRoleError for a superuser connection
 */
export async function assertRuntimeRole(
  sql: Sql | ReservedSql,
  options: { variable: string; expectedRole: string },
): Promise<void> {
  const privileges = await currentRolePrivileges(sql);
  if (!privileges || privileges.superuser || privileges.bypassRls) {
    throw new PrivilegedRuntimeRoleError(
      options.variable,
      options.expectedRole,
    );
  }
}
