/**
 * Database role checks shared by the API and the worker environment loaders.
 * No I/O: they only parse connection URLs.
 */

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
