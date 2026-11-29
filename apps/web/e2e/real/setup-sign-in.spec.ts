import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { waitForMessageTo } from "../support/mailpit";
import { MAILPIT_URL, SETUP_TOKEN } from "./real-env";

/**
 * ORG-001 + AUTH-001 against the real API and Postgres: the first-run wizard
 * creates the organization and admin, and that admin signs in and out. The
 * tests run in order on one database that global-setup.ts emptied.
 */
const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];
// Unique per run: Mailpit keeps messages from earlier runs.
const ADMIN_EMAIL = `admin-${Date.now()}@example.com`;
const ADMIN_PASSWORD = "sample-password-e2e-1";

async function expectNoAxeViolations(page: Page): Promise<void> {
  const results = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
  expect(results.violations).toEqual([]);
}

async function fillSetupWizard(page: Page): Promise<void> {
  await page.getByLabel("Setup token", { exact: true }).fill(SETUP_TOKEN);
  await page.getByLabel("Organization name").fill("Example Org");
  await page.getByLabel("Administrator full name").fill("Sample Admin");
  await page.getByLabel("Administrator email").fill(ADMIN_EMAIL);
  await page.getByLabel("Administrator password").fill(ADMIN_PASSWORD);
  await page.getByRole("button", { name: "Next" }).click();
  await page.getByLabel("Legal company name").fill("Example Org S.L.");
  await page.getByLabel("Company Tax ID (CIF)").fill("SAMPLE-CIF-0001");
  await page.getByLabel("Primary work center name").fill("Head office");
  await page.getByLabel("City").fill("Example City");
  await page.getByRole("button", { name: "Next" }).click();
  await page
    .getByRole("button", { name: "Finish Setup & Launch LibreHR" })
    .click();
}

async function signIn(page: Page, password: string): Promise<void> {
  await page.goto("/en/sign-in");
  await page.getByLabel("Email address").fill(ADMIN_EMAIL);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
}

test.describe.configure({ mode: "serial" });

test("the setup wizard creates the organization and admin (ORG-001)", async ({
  page,
  request,
}) => {
  await page.goto("/en/setup");
  await expectNoAxeViolations(page);
  await fillSetupWizard(page);
  await expect(page).toHaveURL(/\/en\/sign-in/);

  // AUTH-001: the admin's address starts unverified and gets a link.
  const mail = await waitForMessageTo(request, MAILPIT_URL, ADMIN_EMAIL);
  expect(mail.text).toMatch(/\/(ca|es|en)\/verify-email#token=/);
});

test("a wrong password is refused with a translated error (AUTH-001)", async ({
  page,
}) => {
  await signIn(page, "not-the-password-1");
  await expect(
    page
      .getByRole("alert")
      .filter({ hasText: "The email or password provided is incorrect." }),
  ).toBeVisible();
  await expect(page).toHaveURL(/\/en\/sign-in/);
});

test("the admin signs in, sees the app shell and signs out (AUTH-001)", async ({
  page,
}) => {
  await page.goto("/en/sign-in");
  await expectNoAxeViolations(page);
  await signIn(page, ADMIN_PASSWORD);
  await expect(page).toHaveURL(/\/en\/home/);
  const accountMenu = page.getByRole("button", { name: "Account menu" });
  await expect(accountMenu).toBeVisible();

  await accountMenu.click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/en\/sign-in/);
});

test("the wizard refuses a second setup (ORG-001)", async ({ page }) => {
  await page.goto("/en/setup");
  await fillSetupWizard(page);
  await expect(
    page.getByRole("heading", { name: "Setup already completed" }),
  ).toBeVisible();
});
