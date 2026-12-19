import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { mockRoute, seedProfile } from "./support/mock-api";

// AUTH-002 "sign out everywhere": Settings -> Security ends every session of
// the account except this one, after a confirmation.
const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];
const ORG_ID = "00000000-0000-4000-8000-000000000001";
const USER_ID = "00000000-0000-4000-8000-000000000005";
const session = (n: number, isCurrent: boolean) => ({
  id: `00000000-0000-4000-8000-00000000010${n}`,
  createdAt: `2026-12-0${n}T09:00:00.000Z`,
  expiresAt: `2026-12-2${n}T09:00:00.000Z`,
  isCurrent,
});

async function mockSecurityApi(
  page: Page,
  options: { failRevoke: boolean },
): Promise<{ revokeCalls: () => number }> {
  let calls = 0;
  let items = [session(1, true), session(2, false), session(3, false)];
  await mockRoute(page, "**/v1/**", async (route) => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    if (pathname === "/v1/auth/sessions") {
      if (request.method() === "DELETE") {
        calls++;
        if (options.failRevoke)
          return route.fulfill({
            status: 503,
            json: { type: "about:blank", title: "Unavailable", status: 503 },
          });
        const revoked = items.filter((s) => !s.isCurrent).length;
        items = items.filter((s) => s.isCurrent);
        return route.fulfill({ json: { revoked } });
      }
      return route.fulfill({ json: { items } });
    }
    if (pathname === "/v1/settings/security")
      return route.fulfill({
        json: {
          requireTwoFactor: false,
          auditorAccessMaxDays: 90,
          secondaryLeadVisibility: "calendar",
        },
      });
    if (pathname === "/v1/me")
      return route.fulfill({
        json: {
          user: {
            id: USER_ID,
            email: "sample@example.invalid",
            name: "Sample Person",
            role: "employee",
            organizationId: ORG_ID,
            twoFactorEnabled: false,
          },
          organization: {
            id: ORG_ID,
            name: "Example Org",
            slug: "example-org",
            defaultLocale: "en",
            timezone: "Europe/Madrid",
            requireTwoFactor: false,
          },
          permissions: [],
        },
      });
    if (pathname === "/v1/notifications")
      return route.fulfill({ json: { items: [], unreadCount: 0 } });
    return route.fulfill({
      status: 404,
      json: { type: "about:blank", title: "Not Found", status: 404 },
    });
  });
  return { revokeCalls: () => calls };
}

test.beforeEach(async ({ page }) => {
  await seedProfile(page, {
    userId: USER_ID,
    organizationId: ORG_ID,
    role: "employee",
  });
});

test("signs out of every other session and keeps this one", async ({
  page,
}) => {
  const api = await mockSecurityApi(page, { failRevoke: false });
  await page.goto("/en/settings/security");
  const list = page.getByRole("region", { name: "Active sessions" });
  await expect(list.getByRole("listitem")).toHaveCount(3);

  await list
    .getByRole("button", { name: "Sign out of other sessions" })
    .click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("This session stays open");
  const results = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
  expect(results.violations).toEqual([]);
  await dialog
    .getByRole("button", { name: "Sign out of other sessions" })
    .click();

  await expect(list.getByRole("status")).toHaveText("2 other sessions ended.");
  await expect(list.getByRole("listitem")).toHaveCount(1);
  await expect(list.getByRole("listitem")).toContainText("This session");
  await expect(
    list.getByRole("button", { name: "Sign out of other sessions" }),
  ).toHaveCount(0);
  expect(api.revokeCalls()).toBe(1);
  await expect(page).toHaveURL(/\/en\/settings\/security/);
});

test("says so when the other sessions could not be ended", async ({ page }) => {
  await mockSecurityApi(page, { failRevoke: true });
  await page.goto("/en/settings/security");
  const list = page.getByRole("region", { name: "Active sessions" });
  await list
    .getByRole("button", { name: "Sign out of other sessions" })
    .click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Sign out of other sessions" })
    .click();

  await expect(list.getByRole("alert")).toHaveText(
    "The other sessions could not be ended. Try again.",
  );
  // Nothing was ended, so the list stays as it was.
  await expect(list.getByRole("listitem")).toHaveCount(3);
});
