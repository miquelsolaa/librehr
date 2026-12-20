import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { mockRoute, seedProfile } from "./support/mock-api";

// TIM-010: a refused kiosk punch says why. A wrong PIN, a lockout, an
// offline tablet and a device that is no longer signed in each get their
// own message, so nobody keeps retyping a correct PIN.

test.use({ locale: "en-US", timezoneId: "Europe/Madrid" });

const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];

function problem(status: number, code: string, extra: object = {}) {
  return {
    status,
    headers: { "content-type": "application/problem+json" },
    json: { type: "about:blank", title: "Refused", status, code, ...extra },
  };
}

async function enterPin(page: Page, digits: string) {
  // The kiosk shell takes over once GET /v1/me names the role; typing before
  // that would land in the page it replaces.
  await expect(page.getByText("Kiosk device", { exact: true })).toBeVisible();
  await page
    .getByLabel("Employee ID, Email, or Badge")
    .fill("alex@example.invalid");
  for (const digit of digits) {
    await page.getByRole("button", { name: digit, exact: true }).click();
  }
}

async function clockIn(page: Page) {
  await page
    .getByRole("main")
    .getByRole("button", { name: "Clock In", exact: true })
    .click();
}

async function expectNoAxeViolations(page: Page) {
  const results = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
  expect(results.violations).toEqual([]);
}

test.beforeEach(async ({ page }) => {
  await seedProfile(page, { role: "kiosk" });
});

test("a wrong PIN says so and clears the PIN", async ({ page }) => {
  await mockRoute(page, "**/v1/time/kiosk/clock", (route) =>
    route.fulfill(problem(401, "INVALID_CREDENTIALS")),
  );
  await page.goto("/en/kiosk");
  await enterPin(page, "482613");
  // A six-digit PIN shows six digits, not four.
  const pin = page.getByRole("group", { name: "PIN Code" });
  await expect(pin).toContainText("6 digits entered");
  await clockIn(page);
  await expect(page.getByRole("main").getByRole("alert")).toHaveText(
    "The ID or PIN is not correct. Check both and try again. Nothing was recorded.",
  );
  await expect(pin).toContainText("No digits entered");
  await expectNoAxeViolations(page);
});

test("a lockout says how long to wait", async ({ page }) => {
  await mockRoute(page, "**/v1/time/kiosk/clock", (route) =>
    route.fulfill(problem(429, "KIOSK_LOCKED", { retryAfterSeconds: 42 })),
  );
  await page.goto("/en/kiosk");
  await enterPin(page, "4826");
  await clockIn(page);
  await expect(page.getByRole("main").getByRole("alert")).toHaveText(
    "Too many failed attempts. Wait 42 seconds and try again. Nothing was recorded.",
  );
});

test("an offline tablet says the punch was not recorded", async ({ page }) => {
  await mockRoute(page, "**/v1/time/kiosk/clock", (route) =>
    route.abort("internetdisconnected"),
  );
  await page.goto("/en/kiosk");
  await enterPin(page, "4826");
  await clockIn(page);
  await expect(page.getByRole("main").getByRole("alert")).toHaveText(
    "No connection. The punch was not recorded. Check the tablet's network and try again.",
  );
  // The PIN stays, so the punch can be retried once the network is back.
  await expect(page.getByRole("group", { name: "PIN Code" })).toContainText(
    "4 digits entered",
  );
});

test("a kiosk that is no longer signed in offers to sign in again", async ({
  page,
}) => {
  await mockRoute(page, "**/v1/time/kiosk/clock", (route) =>
    route.fulfill(problem(401, "UNAUTHORIZED")),
  );
  await page.goto("/en/kiosk");
  await enterPin(page, "4826");
  await clockIn(page);
  const alert = page.getByRole("main").getByRole("alert");
  await expect(alert).toContainText(
    "This kiosk is no longer signed in, or its access has ended.",
  );
  await expectNoAxeViolations(page);
  await alert.getByRole("button", { name: "Sign in again" }).click();
  await expect(page).toHaveURL(/\/en\/sign-in/);
});
