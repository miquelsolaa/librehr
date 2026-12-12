import { type NextRequest, NextResponse } from "next/server";
import createMiddleware from "next-intl/middleware";
import { locales, defaultLocale } from "@librehr/i18n";
import { buildContentSecurityPolicy } from "@/lib/csp";

const intlMiddleware = createMiddleware({
  locales,
  defaultLocale,
  localePrefix: "always",
  // next-intl 4 defaults to a session cookie; keep the one-year lifetime
  // that v3 used so a chosen locale still survives a browser restart.
  localeCookie: { maxAge: 60 * 60 * 24 * 365 },
});

// Same value and default as the browser API client (lib/api-client.ts).
const API_BASE_URL =
  process.env["NEXT_PUBLIC_API_URL"] ?? "http://localhost:3001";

export function proxy(request: NextRequest): NextResponse {
  // Pass through internal next paths, static files, and healthz API
  if (
    request.nextUrl.pathname.startsWith("/_next") ||
    request.nextUrl.pathname.startsWith("/api/healthz") ||
    request.nextUrl.pathname.includes(".")
  ) {
    return NextResponse.next();
  }

  // SEC-2: a fresh nonce per response. Next reads the policy from the
  // request headers while rendering and puts the nonce on every script it
  // emits, so nothing inline runs without it.
  const nonce = Buffer.from(crypto.randomUUID()).toString("base64");
  const cspHeader = buildContentSecurityPolicy({
    nonce,
    production: process.env["NODE_ENV"] === "production",
    apiBaseUrl: API_BASE_URL,
  });
  // Set on the request before next-intl copies its headers onward to the
  // renderer. A client cannot choose the nonce: both values are overwritten.
  request.headers.set("x-nonce", nonce);
  request.headers.set("Content-Security-Policy", cspHeader);

  const response = intlMiddleware(request);

  // Security headers per COMPLIANCE.md & ARCHITECTURE.md
  response.headers.set("X-Frame-Options", "DENY");
  response.headers.set("X-Content-Type-Options", "nosniff");
  response.headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  response.headers.set(
    "Permissions-Policy",
    "camera=(), microphone=(), geolocation=()",
  );
  response.headers.set("Content-Security-Policy", cspHeader);

  return response;
}

export const config = {
  matcher: ["/((?!_next|.*\\..*|api/healthz).*)"],
};
