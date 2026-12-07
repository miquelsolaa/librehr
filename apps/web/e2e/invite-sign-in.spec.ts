import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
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
