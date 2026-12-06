import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { mockRoute, seedProfile } from "./support/mock-api";

const token = "A".repeat(43);
const password = "sample-login-email-password";
const newEmail = "new-login@example.invalid";
const wcagTags = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];

async function signOutAwareProfile(page: Page) {
  // Seed the browser profile once, so a successful confirmation can clear it.
  await page.goto("/en/sign-in");
  await page.evaluate(() => {
    localStorage.setItem(
      "librehr_auth_session",
      JSON.stringify({
        userId: "account",
        organizationId: "organization",
        email: "old-login@example.invalid",
        name: "Sample Employee",
        role: "employee",
      }),
    );
  });
}

test("requests a login email change from the account menu and checks the new inbox", async ({
  page,
}) => {
  await seedProfile(page);
  const bodies: unknown[] = [];
  await mockRoute(page, "**/v1/me/email", (route) => {
    bodies.push(route.request().postDataJSON());
    return route.fulfill({ status: 202, json: { success: true } });
  });

  await page.goto("/en/home");
  await page.getByRole("button", { name: "Account menu" }).click();
  await page.getByRole("menuitem", { name: "Change login email" }).click();
  await expect(
    page.getByRole("heading", { name: "Change login email" }),
  ).toBeVisible();
  expect(
    (await new AxeBuilder({ page }).withTags(wcagTags).analyze()).violations,
  ).toEqual([]);

  await page.getByLabel("New email address").fill(newEmail);
  await page.getByLabel("Current password").fill(password);
  await page.getByRole("button", { name: "Send confirmation link" }).click();
  await expect(
    page.getByRole("status").filter({ hasText: "Check your new inbox" }),
  ).toBeVisible();
  expect(bodies).toEqual([
    { newEmail, currentPassword: password, locale: "en" },
  ]);
});

test("shows a wrong-password error and lets the user retry", async ({
  page,
}) => {
  await seedProfile(page);
  await mockRoute(page, "**/v1/me/email", (route) =>
    route.fulfill({
      status: 401,
      json: { status: 401, code: "INVALID_CREDENTIALS" },
    }),
  );
  await page.goto("/en/account/email");
  await page.getByLabel("New email address").fill(newEmail);
  await page.getByLabel("Current password").fill("wrong-password");
  const submit = page.getByRole("button", { name: "Send confirmation link" });
  await submit.click();
  await expect(
    page
      .getByRole("alert")
      .filter({ hasText: "The current password is incorrect" }),
  ).toBeVisible();
  await expect(page.getByLabel("New email address")).toHaveValue(newEmail);
  await expect(submit).toBeEnabled();
});

test("opens a link without a write, strips the fragment and confirms only on submit", async ({
  page,
}) => {
  await signOutAwareProfile(page);
  const bodies: unknown[] = [];
  await mockRoute(page, "**/v1/me/email/confirm", (route) => {
    bodies.push(route.request().postDataJSON());
    expect(route.request().method()).toBe("POST");
    expect(route.request().headers()["referer"] ?? "").not.toContain(token);
    expect(route.request().url()).not.toContain(token);
    return route.fulfill({ json: { success: true } });
  });

  await page.goto(`/en/confirm-login-email#token=${token}`);
  const confirm = page.getByRole("button", {
    name: "Confirm new email address",
  });
  await expect(confirm).toBeVisible();
  await expect(page).toHaveURL(/\/en\/confirm-login-email$/);
  expect(bodies).toEqual([]);
  expect(
    (await new AxeBuilder({ page }).withTags(wcagTags).analyze()).violations,
  ).toEqual([]);

  await confirm.click();
  await expect(
    page
      .getByRole("status")
      .filter({ hasText: "Your login email has changed" }),
  ).toBeVisible();
  await expect(page.getByRole("link", { name: "Sign in" })).toHaveAttribute(
    "href",
    "/en/sign-in",
  );
  expect(
    await page.evaluate(() => localStorage.getItem("librehr_auth_session")),
  ).toBeNull();
  expect(bodies).toEqual([{ token }]);
});

test("tells a signed-out user to sign in with the current address first", async ({
  page,
}) => {
  await mockRoute(page, "**/v1/me/email/confirm", (route) =>
    route.fulfill({
      status: 401,
      json: { status: 401, code: "UNAUTHORIZED" },
    }),
  );
  await page.goto(`/en/confirm-login-email#token=${token}`);
  await page.getByRole("button", { name: "Confirm new email address" }).click();
  await expect(
    page.getByText(
      "Sign in with your current email address, then reopen the confirmation link.",
    ),
  ).toBeVisible();
});
