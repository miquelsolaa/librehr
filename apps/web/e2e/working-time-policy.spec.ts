import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { mockRoute, seedProfile } from "./support/mock-api";

// TIM-005: the organization's working-time limits (Settings -> Working-time
// limits). The API is mocked; its rules are covered by
// apps/api/test/working-time-policy-settings-authz.int.test.ts.

const statutory = {
  minimumDailyRestHours: 12,
  maximumDailyHours: 9,
  maximumWeeklyHours: 40,
  weeklyHoursAveraging: "iso_week",
};

async function mockPolicy(
  page: Page,
  answer: (body: Record<string, unknown>) => {
    status: number;
    json: unknown;
  },
) {
  const sent: Record<string, unknown>[] = [];
  await seedProfile(page, { role: "admin" });
  await mockRoute(page, "**/v1/settings/working-time", (route) => {
    if (route.request().method() === "GET") {
      return route.fulfill({
        json: { policy: statutory, defaults: statutory, configured: false },
      });
    }
    const body = route.request().postDataJSON() as Record<string, unknown>;
    sent.push(body);
    return route.fulfill(answer(body));
  });
  return sent;
}

test("an administrator averages weekly hours over the year and saves the limits", async ({
  page,
}) => {
  const sent = await mockPolicy(page, (body) => ({
    status: 200,
    json: { policy: body, defaults: statutory, configured: true },
  }));
  await page.goto("/en/settings");
  await page.getByRole("link", { name: /working-time limits/i }).click();
  await expect(
    page.getByRole("heading", { name: "Working-time limits", exact: true }),
  ).toBeVisible();

  const weekly = page.getByLabel("Maximum hours a week");
  await expect(weekly).toHaveValue("40");
  await expect(page.getByLabel("Every week")).toBeChecked();
  await weekly.fill("38.5");
  await page.getByLabel("Minimum rest between workdays (hours)").fill("11");
  await page.getByLabel("Annual average").check();
  await page.getByRole("button", { name: "Save limits" }).click();

  await expect(
    page.getByRole("status").filter({ hasText: "saved" }),
  ).toBeVisible();
  expect(sent).toEqual([
    {
      minimumDailyRestHours: 11,
      maximumDailyHours: 9,
      maximumWeeklyHours: 38.5,
      weeklyHoursAveraging: "annual",
    },
  ]);
  await expect(weekly).toHaveValue("38.5");
  await expect(page.getByLabel("Annual average")).toBeChecked();

  await page.getByRole("button", { name: "Use statutory values" }).click();
  await expect(weekly).toHaveValue("40");
  await expect(page.getByLabel("Every week")).toBeChecked();

  const axe = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  expect(axe.violations).toEqual([]);
});

test("limits the API refuses keep the draft and explain why", async ({
  page,
}) => {
  const sent = await mockPolicy(page, () => ({
    status: 422,
    json: {
      status: 422,
      code: "INVALID_WORKING_TIME_POLICY",
      title: "Unprocessable Content",
    },
  }));
  await page.goto("/en/settings/working-time");
  const section = page.getByRole("region", { name: "Limits" });
  const daily = section.getByLabel("Maximum ordinary hours a day");

  // Out of range: refused before anything is sent.
  await daily.fill("30");
  await section.getByRole("button", { name: "Save limits" }).click();
  await expect(section.getByRole("alert")).toContainText("within its range");
  expect(sent).toEqual([]);

  await daily.fill("10");
  await section.getByRole("button", { name: "Save limits" }).click();
  await expect(section.getByRole("alert")).toContainText(
    "cannot be higher than the weekly maximum",
  );
  await expect(daily).toHaveValue("10");
  expect(sent).toHaveLength(1);

  const axe = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  expect(axe.violations).toEqual([]);
});
