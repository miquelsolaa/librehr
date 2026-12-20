import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { mockRoute, seedProfile } from "./support/mock-api";

// A failed request must never look like an empty list or a silent success.

const WCAG = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];

async function expectAxeClean(page: Page) {
  const results = await new AxeBuilder({ page }).withTags(WCAG).analyze();
  expect(results.violations).toEqual([]);
}

/** Fails the first GET to `url` with 503, then answers `json`. */
async function failOnceThen(page: Page, url: string, json: unknown) {
  let calls = 0;
  await mockRoute(page, url, (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    calls += 1;
    return calls === 1
      ? route.fulfill({ status: 503 })
      : route.fulfill({ json });
  });
}

test("tokens: a failed load shows an error with retry, not an empty list", async ({
  page,
}) => {
  await seedProfile(page, { role: "admin" });
  await failOnceThen(page, "**/v1/tokens", []);
  await page.goto("/en/settings/tokens");
  const alert = page.locator("main").getByRole("alert");
  await expect(alert).toContainText("Your tokens could not be loaded.");
  await expect(page.getByText("No personal access tokens")).toHaveCount(0);
  await expectAxeClean(page);
  await alert.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByText("No personal access tokens")).toBeVisible();
  await expect(alert).toHaveCount(0);
});

test("tokens: a failed revoke says the token still works", async ({ page }) => {
  await seedProfile(page, { role: "admin" });
  await mockRoute(page, "**/v1/tokens**", (route) => {
    if (route.request().method() === "DELETE")
      return route.fulfill({ status: 503 });
    return route.fulfill({
      json: [
        {
          id: "00000000-0000-4000-8000-000000000001",
          name: "Sample token",
          prefix: "lhr_abcd",
          scopes: ["read"],
          lastUsedAt: null,
          expiresAt: null,
          createdAt: "2026-11-01T08:00:00.000Z",
        },
      ],
    });
  });
  await page.goto("/en/settings/tokens");
  await page.getByRole("button", { name: "Revoke" }).click();
  await expect(page.locator("main").getByRole("alert")).toContainText(
    "could not be revoked",
  );
  await expect(page.getByText("Sample token")).toBeVisible();
});

test("kiosk PIN: a failed save keeps the dialog open with an error", async ({
  page,
}) => {
  const employee = "person-pin";
  await seedProfile(page, { role: "admin" });
  await mockRoute(page, `**/v1/employees/${employee}`, (route) =>
    route.fulfill({
      json: {
        id: employee,
        firstName: "Alex",
        lastName: "Example",
        status: "active",
        email: "alex@example.invalid",
      },
    }),
  );
  await mockRoute(page, `**/v1/people/${employee}/emergency-contacts`, (r) =>
    r.fulfill({ json: [] }),
  );
  let attempts = 0;
  await mockRoute(page, `**/v1/people/${employee}/pin`, (route) => {
    attempts += 1;
    return attempts === 1
      ? route.fulfill({ status: 503 })
      : route.fulfill({ json: { success: true } });
  });
  await page.goto(`/en/people/${employee}`);
  await page.getByRole("button", { name: "Set PIN" }).click();
  const dialog = page.getByRole("dialog");
  const input = dialog.getByLabel(/PIN/);
  await input.fill("4821");
  await dialog.getByRole("button", { name: "Save PIN" }).click();
  await expect(dialog.getByRole("alert")).toContainText(
    "The PIN could not be saved.",
  );
  await expect(input).toHaveAttribute("aria-invalid", "true");
  await expectAxeClean(page);
  await dialog.getByRole("button", { name: "Save PIN" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText("The kiosk PIN is configured")).toBeVisible();
  expect(attempts).toBe(2);
});

test("team calendar: a failed load is not shown as an empty month", async ({
  page,
}) => {
  await seedProfile(page, { role: "manager" });
  await failOnceThen(page, "**/v1/calendar/team-absences**", []);
  // The subscription panel below the calendar loads fine (LEA-009).
  await mockRoute(page, "**/v1/calendar/subscription", (route) =>
    route.fulfill({
      json: { active: false, createdAt: null, lastUsedAt: null },
    }),
  );
  await page.goto("/en/time-off/calendar");
  const alert = page.locator("main").getByRole("alert");
  await expect(alert).toContainText("The team calendar could not be loaded.");
  await expectAxeClean(page);
  await alert.getByRole("button", { name: "Try again" }).click();
  await expect(alert).toHaveCount(0);
});

test("time corrections: a failed load is not shown as no corrections", async ({
  page,
}) => {
  await seedProfile(page);
  await failOnceThen(page, "**/v1/time/corrections**", []);
  await page.goto("/en/time/corrections");
  const alert = page.locator("main").getByRole("alert");
  await expect(alert).toContainText("Your corrections could not be loaded.");
  await expectAxeClean(page);
  await alert.getByRole("button", { name: "Try again" }).click();
  await expect(alert).toHaveCount(0);
});
