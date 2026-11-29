/**
 * Detects database roles that still accept the development password
 * (sec-db finding 6, decision D12).
 *
 * Migration 0015 created `librehr_app` with this password when the role was
 * missing, and the development compose file uses it for every role. A
 * migration cannot read or rotate passwords without superuser rights, so
 * `pnpm run doctor` tries to sign in with it in production instead. Pure
 * logic: the caller passes the function that attempts the login.
 */

/** The password of the development compose file and of migration 0015. */
export const DEV_PASSWORD = "librehr_dev_password";

/**
 * Roles that may have been created with {@link DEV_PASSWORD}: the example env
 * files set it for every login role, including the worker's.
 */
export const DEV_PASSWORD_ROLES = [
  "librehr_app",
  "librehr_owner",
  "librehr_worker",
] as const;

export type LoginOutcome = "accepted" | "rejected" | "unknown";

export interface DevPasswordProbe {
  role: string;
  outcome: LoginOutcome;
}

export interface DevPasswordCheck {
  status: "pass" | "warn" | "fail";
  message: string;
}

// SQLSTATE 28P01 invalid_password, 28000 invalid_authorization_specification
// (e.g. no pg_hba.conf entry for the role): the server refused the login.
const REJECTED_CODES = new Set(["28P01", "28000"]);

/** Classifies a failed login: refused by the server, or not decided. */
export function classifyLoginError(error: unknown): "rejected" | "unknown" {
  if (typeof error === "object" && error !== null && "code" in error) {
    const code = (error as { code: unknown }).code;
    if (typeof code === "string" && REJECTED_CODES.has(code)) {
      return "rejected";
    }
  }
  return "unknown";
}

/**
 * The configured database URL with the role and the development password
 * swapped in (same host, port, database and TLS options). Never log it.
 *
 * @example
 * devPasswordUrl("postgres://librehr_app:s3cret@db:5432/librehr", "librehr_owner");
 * // => "postgres://librehr_owner:librehr_dev_password@db:5432/librehr"
 */
export function devPasswordUrl(databaseUrl: string, role: string): string {
  const url = new URL(databaseUrl);
  url.username = encodeURIComponent(role);
  url.password = encodeURIComponent(DEV_PASSWORD);
  return url.toString();
}

/**
 * Tries the development password for each role. `login` must resolve when
 * the server accepts the login and reject with the driver's error otherwise.
 */
export async function probeDevPasswordLogins(
  databaseUrl: string,
  login: (url: string) => Promise<void>,
  roles: readonly string[] = DEV_PASSWORD_ROLES,
): Promise<DevPasswordProbe[]> {
  const probes: DevPasswordProbe[] = [];
  for (const role of roles) {
    let outcome: LoginOutcome;
    try {
      await login(devPasswordUrl(databaseUrl, role));
      outcome = "accepted";
    } catch (error) {
      outcome = classifyLoginError(error);
    }
    probes.push({ role, outcome });
  }
  return probes;
}

/** Turns the probes into a doctor check. Messages name roles, never secrets. */
export function devPasswordCheck(
  probes: readonly DevPasswordProbe[],
): DevPasswordCheck {
  const accepted = probes.filter((p) => p.outcome === "accepted");
  if (accepted.length > 0) {
    const roles = accepted.map((p) => p.role).join(", ");
    return {
      status: "fail",
      message: `${roles} accept${accepted.length === 1 ? "s" : ""} the development password (or the server trusts every login); set a new password with ALTER ROLE ... PASSWORD as the bootstrap superuser (docs/guides/upgrading.md)`,
    };
  }
  const unknown = probes.filter((p) => p.outcome === "unknown");
  if (unknown.length > 0) {
    return {
      status: "warn",
      message: `could not verify ${unknown.map((p) => p.role).join(", ")} (server unreachable or unexpected error)`,
    };
  }
  return {
    status: "pass",
    message: `${probes.map((p) => p.role).join(", ")} reject the development password`,
  };
}
