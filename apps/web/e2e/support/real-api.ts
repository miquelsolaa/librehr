import AxeBuilder from "@axe-core/playwright";
import { expect, type APIRequestContext, type Page } from "@playwright/test";
import {
  ADMIN_EMAIL,
  ADMIN_NAME,
  ADMIN_PASSWORD,
  API_URL,
  SETUP_TOKEN,
} from "../real/real-env";

/**
 * Helpers for the real-API suite (e2e/real). Requests go to the real API
 * through a page's request context, which shares that page's cookies, so a
 * call made after signing in runs as that user.
 */
const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];

export async function expectNoAxeViolations(page: Page): Promise<void> {
  const results = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
  expect(results.violations).toEqual([]);
}

export async function signIn(
  page: Page,
  email: string,
  password: string,
): Promise<void> {
  await page.goto("/en/sign-in");
  await page.getByLabel("Email address").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
}

/** Problem details code of an error response (RFC 9457). */
export async function problemCode(
  response: Awaited<ReturnType<APIRequestContext["get"]>>,
): Promise<unknown> {
  const body = (await response.json()) as { code?: unknown };
  return body.code;
}

/**
 * Runs the setup wizard (ORG-001) unless the instance is already set up, so
 * a spec can start from either an empty database or the organization
 * setup-sign-in.spec.ts created. Both use the run's admin credentials.
 */
export async function ensureInstanceSetUp(
  request: APIRequestContext,
): Promise<void> {
  const res = await request.post(`${API_URL}/v1/org/setup-wizard`, {
    headers: { "X-Setup-Token": SETUP_TOKEN },
    data: {
      orgName: "Example Org",
      orgSlug: "example-org",
      adminName: ADMIN_NAME,
      adminEmail: ADMIN_EMAIL,
      adminPassword: ADMIN_PASSWORD,
      defaultLocale: "en",
      timezone: "Europe/Madrid",
      legalEntityName: "Example Org S.L.",
      legalEntityCif: "SAMPLE-CIF-0001",
      locationName: "Head office",
      locationCity: "Example City",
      locationRegion: "Example Region",
    },
  });
  if (res.status() === 409) {
    expect(await problemCode(res)).toBe("SETUP_ALREADY_COMPLETED");
    return;
  }
  expect(res.status(), await res.text()).toBe(200);
}

/** POSTs JSON to the real API and returns the parsed body. */
export async function apiPost<T>(
  request: APIRequestContext,
  path: string,
  data: unknown,
  expectedStatus = 201,
): Promise<T> {
  const res = await request.post(`${API_URL}/v1${path}`, { data });
  expect(res.status(), await res.text()).toBe(expectedStatus);
  return (await res.json()) as T;
}

/** PUTs JSON to the real API and returns the parsed body. */
export async function apiPut<T>(
  request: APIRequestContext,
  path: string,
  data: unknown,
): Promise<T> {
  const res = await request.put(`${API_URL}/v1${path}`, { data });
  expect(res.status(), await res.text()).toBe(200);
  return (await res.json()) as T;
}

/** GETs JSON from the real API. */
export async function apiGet<T>(
  request: APIRequestContext,
  path: string,
): Promise<T> {
  const res = await request.get(`${API_URL}/v1${path}`);
  expect(res.status(), await res.text()).toBe(200);
  return (await res.json()) as T;
}
