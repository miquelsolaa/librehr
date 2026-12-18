/**
 * Where the sign-in page sends someone back to after an expired session.
 *
 * The value travels in the address bar, so anyone can craft it: only a path
 * on this origin is accepted (never `//host`, `/\host` or a full URL, which
 * would make the sign-in page an open redirect), and never an auth page,
 * whose fragment may carry a one-time token.
 */
export const RETURN_TO_PARAM = "returnTo";

const AUTH_PAGE =
  /^\/[^/]+\/(sign-in|setup|invite|forgot-password|reset-password|verify-email|confirm-login-email|sso)(\/|$)/;

/**
 * The same-origin path (with query, without fragment) `raw` points to, or
 * null when it is missing or not safe to navigate to.
 *
 * @example
 * safeReturnPath("/ca/time-off?view=list", "https://hr.example") // "/ca/time-off?view=list"
 * safeReturnPath("//evil.example/x", "https://hr.example") // null
 */
export function safeReturnPath(
  raw: string | null | undefined,
  origin: string,
): string | null {
  if (!raw || raw.length > 2048) return null;
  // Only a root-relative path; backslashes and control characters are
  // normalised by browsers into other hosts, so refuse them outright.
  if (!raw.startsWith("/") || raw.startsWith("//")) return null;
  if (raw.includes("\\") || hasControlCharacter(raw)) return null;
  let url: URL;
  let base: URL;
  try {
    base = new URL(origin);
    url = new URL(raw, base);
  } catch {
    return null;
  }
  if (url.origin !== base.origin) return null;
  if (AUTH_PAGE.test(url.pathname)) return null;
  return url.pathname + url.search;
}

/** The sign-in page, asked to return to `returnTo` when it is safe. */
export function signInPath(locale: string, returnTo: string | null): string {
  const base = `/${locale}/sign-in`;
  return returnTo
    ? `${base}?${new URLSearchParams({ [RETURN_TO_PARAM]: returnTo }).toString()}`
    : base;
}

/**
 * Where a person lands right after signing in: a kiosk device account goes
 * straight to the kiosk screen (TIM-010), everyone else to home.
 *
 * @example
 * landingPath("ca", "kiosk") // "/ca/kiosk"
 * landingPath("es", "employee") // "/es/home"
 */
export function landingPath(locale: string, role: string): string {
  return role === "kiosk" ? `/${locale}/kiosk` : `/${locale}/home`;
}

function hasControlCharacter(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}
