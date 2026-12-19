import { expect, test } from "@playwright/test";
import { seedProfile } from "./support/mock-api";

// Guards apps/web/src/proxy.ts (Next 16 renamed middleware to proxy): if the
// file stopped being picked up, pages would ship without security headers and
// without the locale redirect, and nothing else would fail.

test("pages carry the security headers", async ({ request }) => {
  const res = await request.get("/en/sign-in");
  expect(res.status()).toBe(200);
  const headers = res.headers();
  expect(headers["content-security-policy"]).toContain("default-src 'self'");
  expect(headers["content-security-policy"]).toContain(
    "frame-ancestors 'none'",
  );
  expect(headers["x-frame-options"]).toBe("DENY");
  expect(headers["x-content-type-options"]).toBe("nosniff");
  expect(headers["referrer-policy"]).toBe("strict-origin-when-cross-origin");
  expect(headers["permissions-policy"]).toBe(
    "camera=(), microphone=(), geolocation=()",
  );
});

/** The sources of one CSP directive. */
function directive(policy: string, name: string): string[] {
  const found = policy
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${name} `));
  return found ? found.split(" ").slice(1) : [];
}

test("SEC-2: scripts need a per-response nonce and local ports are not open", async ({
  request,
}) => {
  const policies = await Promise.all(
    [1, 2].map(async () => {
      const res = await request.get("/en/sign-in");
      return res.headers()["content-security-policy"] ?? "";
    }),
  );
  const nonces = policies.map((policy) => {
    const scripts = directive(policy, "script-src");
    expect(scripts).not.toContain("'unsafe-inline'");
    expect(scripts).not.toContain("'unsafe-eval'");
    expect(scripts).toContain("'strict-dynamic'");
    const nonce = scripts.find((source) => source.startsWith("'nonce-"));
    expect(nonce).toBeTruthy();
    // The production build under test talks to the API on one known port.
    const connect = directive(policy, "connect-src");
    expect(connect).toContain("'self'");
    expect(connect.filter((source) => source.includes("*"))).toEqual([]);
    expect(directive(policy, "worker-src")).toEqual(["'self'"]);
    return nonce;
  });
  expect(nonces[0]).not.toBe(nonces[1]);
});

test("SEC-2: the app boots and stays interactive under the nonce policy", async ({
  page,
}) => {
  const violations: string[] = [];
  page.on("console", (message) => {
    if (/content security policy/i.test(message.text())) {
      violations.push(message.text());
    }
  });
  page.on("pageerror", (error) => violations.push(error.message));
  await page.addInitScript(() => {
    document.addEventListener("securitypolicyviolation", (event) => {
      // Surfaces as a console message the listener above records.
      console.error(
        `Content Security Policy violation: ${event.violatedDirective} ${event.blockedURI} at ${event.sourceFile}:${event.lineNumber}:${event.columnNumber}`,
      );
    });
  });

  // Signed out: the page hydrates (the form reacts to input).
  await page.goto("/en/sign-in");
  await page.getByLabel("Email address").fill("sample@example.invalid");
  await expect(page.getByLabel("Email address")).toHaveValue(
    "sample@example.invalid",
  );

  // Signed in: the shell hydrates, a client-rendered menu opens, and a
  // client-side navigation loads another page's scripts.
  await seedProfile(page, { role: "admin", name: "Sample Person" });
  await page.goto("/en/home");
  await page.getByRole("button", { name: "Account" }).click();
  await expect(page.getByRole("menu")).toBeVisible();
  await page.keyboard.press("Escape");
  await page.goto("/en/reports");
  await expect(page).toHaveURL(/\/en\/reports$/);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();

  expect(violations).toEqual([]);
});

test("paths without a locale redirect to a locale-prefixed URL", async ({
  request,
}) => {
  for (const path of ["/", "/people"]) {
    const res = await request.get(path, {
      maxRedirects: 0,
      headers: { "accept-language": "en" },
    });
    expect(res.status(), path).toBeGreaterThanOrEqual(300);
    expect(res.status(), path).toBeLessThan(400);
    expect(res.headers()["location"], path).toMatch(
      new RegExp(`/en${path === "/" ? "/?" : path}$`),
    );
  }
});

test("a chosen locale is remembered for a year", async ({ request }) => {
  // The cookie is written when the URL locale differs from the browser's.
  const res = await request.get("/es/sign-in", {
    headers: { "accept-language": "en" },
  });
  const cookie = res
    .headersArray()
    .find(
      (h) =>
        h.name.toLowerCase() === "set-cookie" &&
        h.value.startsWith("NEXT_LOCALE="),
    );
  expect(cookie?.value).toMatch(/^NEXT_LOCALE=es;/);
  expect(cookie?.value).toMatch(/Max-Age=31536000/i);
});
