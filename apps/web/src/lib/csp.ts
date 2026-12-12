export interface CspOptions {
  /** Fresh for every response; Next adds it to the scripts it emits. */
  nonce: string;
  /** False only for the development server. */
  production: boolean;
  /**
   * Where the browser reaches the API (`NEXT_PUBLIC_API_URL`). An empty
   * string means the web app's own origin.
   */
  apiBaseUrl: string;
}

/** Origin of an absolute URL, or null for a relative or unreadable one. */
function originOf(url: string): string | null {
  try {
    const { origin } = new URL(url);
    return origin === "null" ? null : origin;
  } catch {
    return null;
  }
}

/**
 * The Content-Security-Policy for application pages (strictly self-hosted,
 * no external CDNs).
 *
 * Scripts run only with the per-response nonce: no `'unsafe-inline'`, and
 * `'unsafe-eval'` only for the development server, which needs it.
 * `'strict-dynamic'` lets the nonced bootstrap load the page's own chunks.
 * The browser may connect to this origin and to the configured API origin;
 * any local port is allowed only in development.
 */
export function buildContentSecurityPolicy({
  nonce,
  production,
  apiBaseUrl,
}: CspOptions): string {
  const apiOrigin = originOf(apiBaseUrl);
  const scriptSrc = [
    "'self'",
    `'nonce-${nonce}'`,
    "'strict-dynamic'",
    ...(production ? [] : ["'unsafe-eval'"]),
  ];
  const connectSrc = [
    "'self'",
    ...(apiOrigin ? [apiOrigin] : []),
    ...(production ? [] : ["http://localhost:*", "http://127.0.0.1:*"]),
  ];
  return [
    "default-src 'self'",
    `script-src ${scriptSrc.join(" ")}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    `connect-src ${[...new Set(connectSrc)].join(" ")}`,
    // The offline clock's service worker. Stated on its own: workers fall
    // back to script-src, where 'strict-dynamic' switches 'self' off.
    "worker-src 'self'",
    "object-src 'none'",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join("; ");
}
