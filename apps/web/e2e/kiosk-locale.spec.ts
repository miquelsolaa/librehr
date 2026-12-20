import { expect, test } from "@playwright/test";
import { seedProfile } from "./support/mock-api";

// TIM-010: the kiosk clock follows the app's language, not the tablet's.
test.use({ locale: "en-US", timezoneId: "Europe/Madrid" });

test("the kiosk shows date and time in the app locale", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-03-11T10:05:00.000Z"));
  await seedProfile(page, { role: "admin" });
  await page.goto("/ca/kiosk");
  const main = page.getByRole("main");
  await expect(main.getByText(/dimecres/)).toBeVisible();
  await expect(main.getByText(/març/)).toBeVisible();
  await expect(main.getByText("11:05:00")).toBeVisible();
  await expect(main.getByText(/Wednesday|March/)).toHaveCount(0);
});
