import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { mockRoute } from "./support/mock-api";
import { AXE_TAGS } from "./support/time-export";

// AUTH-001/002: a session that expired or was revoked while the browser kept
// its cached profile. GET /v1/me answering 401 means signed out: the shell
// forgets the profile and opens the sign-in page, which brings the person
// back to where they were once they sign in again.

const PROFILE_KEY = "librehr_auth_session";
const STALE_NAME = "Stale Previous User";
const USER_ID = "00000000-0000-4000-8000-0000000000a1";
const ORG_ID = "00000000-0000-4000-8000-000000000001";

const unauthorized = {
  type: "about:blank",
  title: "Unauthorized",
  status: 401,
  code: "UNAUTHORIZED",
};

/**
 * Seeds the cached profile once per tab. `seedProfile` re-seeds on every
 * navigation, which would hide whether the app cleared it.
 */
async function seedStaleProfile(page: Page, role: string): Promise<void> {
  await page.addInitScript(
    ({ key, value }) => {
      if (sessionStorage.getItem("e2e-seeded")) return;
      sessionStorage.setItem("e2e-seeded", "1");
      localStorage.setItem(key, JSON.stringify(value));
    },
    {
      key: PROFILE_KEY,
      value: {
        userId: USER_ID,
        organizationId: ORG_ID,
        email: "stale@example.invalid",
        name: STALE_NAME,
        role,
      },
    },
  );
}

/** GET /v1/me: 401 until `signedIn()` is called, then the account. */
async function mockMe(page: Page): Promise<{ signedIn: () => void }> {
  let signedIn = false;
  await mockRoute(page, "**/v1/me", (route) =>
    signedIn
      ? route.fulfill({
          json: {
            user: {
              id: USER_ID,
              email: "sample@example.invalid",
              name: "Sample Person",
              role: "employee",
              organizationId: ORG_ID,
            },
            organization: {
              id: ORG_ID,
              name: "Example Coop",
              slug: "example-coop",
              defaultLocale: "en",
              timezone: "Europe/Madrid",
            },
            permissions: [],
            emailVerified: true,
          },
        })
      : route.fulfill({
          status: 401,
          contentType: "application/problem+json",
          json: unauthorized,
        }),
  );
  return { signedIn: () => (signedIn = true) };
}

async function mockSignIn(page: Page): Promise<void> {
  await mockRoute(page, "**/v1/auth/sign-in", (route) =>
    route.fulfill({
      json: {
        user: {
          id: USER_ID,
          email: "sample@example.invalid",
          name: "Sample Person",
          role: "employee",
          organizationId: ORG_ID,
        },
        expiresAt: new Date(Date.now() + 600_000).toISOString(),
      },
    }),
  );
}

async function signIn(page: Page): Promise<void> {
  await page.getByLabel("Email address").fill("sample@example.invalid");
  await page.getByLabel("Password").fill("sample-password-1");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
}

test("an expired session opens sign-in and forgets the cached profile", async ({
  page,
}) => {
  await seedStaleProfile(page, "employee");
  await mockMe(page);

  await page.goto("/en/home");

  await expect(page).toHaveURL(/\/en\/sign-in\?returnTo=%2Fen%2Fhome$/);
  await expect(
    page.getByRole("heading", { name: "Sign in to LibreHR" }),
  ).toBeVisible();
  expect(
    await page.evaluate((key) => localStorage.getItem(key), PROFILE_KEY),
  ).toBeNull();
  await expect(page.getByText(STALE_NAME)).toHaveCount(0);
  const results = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze();
  expect(results.violations).toEqual([]);
});

test("signing in again returns to the page the session expired on", async ({
  page,
}) => {
  await seedStaleProfile(page, "employee");
  const me = await mockMe(page);
  await mockSignIn(page);

  await page.goto("/en/time-off?view=list");
  await expect(page).toHaveURL(
    /\/en\/sign-in\?returnTo=%2Fen%2Ftime-off%3Fview%3Dlist$/,
  );

  me.signedIn();
  await signIn(page);
  await expect(page).toHaveURL(/\/en\/time-off\?view=list$/);
});

test("a revoked kiosk device lands on sign-in too", async ({ page }) => {
  await seedStaleProfile(page, "kiosk");
  await mockMe(page);

  await page.goto("/en/kiosk");

  await expect(page).toHaveURL(/\/en\/sign-in\?returnTo=%2Fen%2Fkiosk$/);
  expect(
    await page.evaluate((key) => localStorage.getItem(key), PROFILE_KEY),
  ).toBeNull();
});

test("a return path to another site is ignored after signing in", async ({
  page,
}) => {
  await mockMe(page).then((me) => me.signedIn());
  await mockSignIn(page);

  await page.goto("/en/sign-in?returnTo=%2F%2Fevil.example%2Fphish");
  await signIn(page);

  await expect(page).toHaveURL(/\/en\/home$/);
});

test("a failed /v1/me without an answer keeps the person signed in", async ({
  page,
}) => {
  await seedStaleProfile(page, "employee");
  await page.route("**/v1/me", (route) => route.abort("internetdisconnected"));

  await page.goto("/en/home");

  await expect(page).toHaveURL(/\/en\/home$/);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  expect(
    await page.evaluate((key) => localStorage.getItem(key), PROFILE_KEY),
  ).not.toBeNull();
});
