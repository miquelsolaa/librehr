import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { mockRoute } from "./support/mock-api";

test.beforeEach(async ({ page }) => {
  await mockRoute(page, "**/v1/invitations/sample-invite-token", (route) =>
    route.fulfill({
      json: {
        email: "invitee@example.invalid",
        role: "employee",
        orgName: "Sample Org",
        expiresAt: "2099-01-01T00:00:00.000Z",
      },
    }),
  );
});

test("accepted invitation requests sign-in and offers a keyboard accessible link", async ({
  page,
}) => {
  let submissions = 0;
  await mockRoute(page, "**/v1/invitations/accept", (route) => {
    submissions++;
    return route.fulfill({ json: { requiresSignIn: true } });
  });
  await page.goto("/en/invite/sample-invite-token");
  await page.getByLabel("Your full name").fill("Sample Person");
  await page.getByLabel("Create a password").fill("sample-password");
  await page.getByRole("button", { name: /Accept Invitation/ }).click();
  await expect(page.getByRole("status")).toContainText("Invitation accepted");
  await expect(page.getByText(/two-factor authentication/)).toBeVisible();
  await expect(
    page.getByRole("button", { name: /Accept Invitation/ }),
  ).toHaveCount(0);
  const link = page.getByRole("link", { name: "Sign in", exact: true });
  await expect(link).toHaveAttribute("href", "/en/sign-in");
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();
  expect(results.violations).toEqual([]);
  for (
    let tab = 0;
    tab < 30 &&
    !(await link.evaluate((element) => element === document.activeElement));
    tab++
  ) {
    await page.keyboard.press("Tab");
  }
  await expect(link).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/en\/sign-in$/);
  expect(submissions).toBe(1);
});

test("a failed acceptance shows an accessible error and keeps the form", async ({
  page,
}) => {
  await mockRoute(page, "**/v1/invitations/accept", (route) =>
    route.fulfill({ status: 401, json: { code: "INVALID_CREDENTIALS" } }),
  );
  await page.goto("/en/invite/sample-invite-token");
  await page.getByLabel("Your full name").fill("Sample Person");
  await page.getByLabel("Create a password").fill("sample-password");
  await page.getByRole("button", { name: /Accept Invitation/ }).click();
  await expect(
    page.getByRole("alert").filter({ hasText: "could not be accepted" }),
  ).toContainText("could not be accepted");
  await expect(
    page.getByRole("button", { name: /Accept Invitation/ }),
  ).toBeVisible();
});

const ORG_ID = "00000000-0000-4000-8000-000000000001";
const USER_ID = "00000000-0000-4000-8000-0000000000a7";

/**
 * Accepting signs the invitee in (the API sets the session cookie and
 * answers with the account). Every other call answers as that account.
 */
async function mockAcceptedSession(page: Page, role: string, name: string) {
  const user = {
    id: USER_ID,
    email: "invitee@example.invalid",
    name,
    role,
    organizationId: ORG_ID,
  };
  await mockRoute(page, "**/v1/**", (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === "/v1/invitations/sample-invite-token") {
      return route.fallback();
    }
    if (pathname === "/v1/invitations/accept") {
      return route.fulfill({
        json: { user, expiresAt: "2099-01-01T00:00:00.000Z" },
      });
    }
    if (pathname === "/v1/me") {
      return route.fulfill({
        json: {
          user,
          organization: {
            id: ORG_ID,
            name: "Sample Org",
            slug: "sample-org",
            defaultLocale: "en",
            timezone: "Europe/Madrid",
          },
          permissions: [],
          emailVerified: true,
        },
      });
    }
    if (pathname === "/v1/notifications") {
      return route.fulfill({ json: { items: [], unreadCount: 0 } });
    }
    // Screens around the shell report what they cannot load.
    return route.fulfill({
      status: 404,
      contentType: "application/problem+json",
      json: { type: "about:blank", title: "Not Found", status: 404 },
    });
  });
}

async function accept(page: Page) {
  await page.goto("/en/invite/sample-invite-token");
  await page.getByLabel("Your full name").fill("Sample Person");
  await page.getByLabel("Create a password").fill("sample-password");
  await page.getByRole("button", { name: /Accept Invitation/ }).click();
}

test("an accepted invitation opens the workspace signed in", async ({
  page,
}) => {
  await mockAcceptedSession(page, "employee", "Sample Person");
  await accept(page);
  await expect(page).toHaveURL(/\/en\/home$/);
  // The shell knows who signed in: home greets the account, offers the
  // account menu, and does not ask to sign in again.
  await expect(
    page.getByRole("heading", { name: "Hello, Sample Person" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Account menu" }),
  ).toBeVisible();
  await expect(page.getByText("Sign in to see your information.")).toHaveCount(
    0,
  );
  expect(
    await page.evaluate(() => localStorage.getItem("librehr_auth_session")),
  ).toContain(USER_ID);
});

test("an accepted kiosk invitation opens the kiosk screen", async ({
  page,
}) => {
  await mockAcceptedSession(page, "kiosk", "Front desk tablet");
  await accept(page);
  await expect(page).toHaveURL(/\/en\/kiosk$/);
  await expect(
    page.getByRole("heading", { name: "Shared Tablet Kiosk" }),
  ).toBeVisible();
  await expect(page.getByLabel("Employee ID, Email, or Badge")).toBeVisible();
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  expect(results.violations).toEqual([]);
});
