import AxeBuilder from "@axe-core/playwright";
import { test, expect } from "@playwright/test";
import { mockRoute } from "./support/mock-api";

// LEA-001 (finding 17): the request form follows the leave type's rules.
// Finding 26: a failed leave-type load is explained and can be retried.
const WHOLE_DAYS = {
  id: "22222222-2222-4222-8222-222222222222",
  name: "Marriage",
  code: "MARRIAGE",
  isPaid: true,
  requiresApproval: false,
  halfDaysAllowed: false,
  countsWorkingDays: false,
  color: "#3b82f6",
};
const VACATION = {
  ...WHOLE_DAYS,
  id: "11111111-1111-4111-8111-111111111111",
  name: "Vacation",
  code: "VAC",
  requiresApproval: true,
  halfDaysAllowed: true,
  countsWorkingDays: true,
};

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() =>
    localStorage.setItem(
      "librehr_auth_session",
      JSON.stringify({
        userId: "test",
        organizationId: "test",
        email: "test@example.invalid",
        role: "employee",
        token: "test",
      }),
    ),
  );
  await mockRoute(page, "**/v1/leave/blackouts", (route) =>
    route.fulfill({ json: [] }),
  );
});

test("a failed leave-type load shows an error and can be retried", async ({
  page,
}) => {
  let fails = true;
  await mockRoute(page, "**/v1/leave/types", async (route) => {
    if (fails) {
      fails = false;
      await route.fulfill({ status: 500, body: "error" });
    } else await route.fulfill({ json: [VACATION] });
  });
  await page.goto("/en/time-off/request");
  const alert = page.locator("main").getByRole("alert");
  await expect(alert).toContainText("leave types could not be loaded");
  await expect(
    page.getByRole("button", { name: "Submit Request" }),
  ).toBeDisabled();
  const accessibility = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();
  expect(accessibility.violations).toEqual([]);

  await alert.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByRole("option", { name: /Vacation/ })).toHaveCount(1);
  await expect(page.locator("main").getByRole("alert")).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Submit Request" }),
  ).toBeEnabled();
});

test("a whole-days type hides the half-day options and sends none", async ({
  page,
}) => {
  let body: Record<string, unknown> | null = null;
  await mockRoute(page, "**/v1/leave/types", (route) =>
    route.fulfill({ json: [VACATION, WHOLE_DAYS] }),
  );
  await mockRoute(page, "**/v1/leave/requests", async (route) => {
    if (route.request().method() === "POST") {
      body = route.request().postDataJSON() as Record<string, unknown>;
      return route.fulfill({ status: 201, json: { id: "req-1" } });
    }
    return route.fulfill({ json: [] });
  });
  await mockRoute(page, "**/v1/leave/balance", (route) =>
    route.fulfill({ status: 500, body: "not under test" }),
  );
  await page.goto("/en/time-off/request");
  await page.getByLabel("Half-day start").check();
  await page.getByLabel("Leave Type").selectOption(WHOLE_DAYS.id);
  await expect(page.getByLabel("Half-day start")).toHaveCount(0);
  await expect(page.getByLabel("Half-day end")).toHaveCount(0);
  await expect(page.getByText("Whole days only")).toBeVisible();
  await expect(page.getByText("Counts calendar days")).toBeVisible();
  await expect(page.getByText("Approved on submission")).toBeVisible();

  const dates = page.locator('input[type="date"]');
  await dates.nth(0).fill("2030-06-01");
  await dates.nth(1).fill("2030-06-15");
  await page.getByRole("button", { name: "Submit Request" }).click();
  await expect.poll(() => body).not.toBeNull();
  expect(body).toMatchObject({
    leaveTypeId: WHOLE_DAYS.id,
    halfDayStart: false,
    halfDayEnd: false,
  });
});

test("a missing holiday calendar is explained, not reported as a retry", async ({
  page,
}) => {
  await mockRoute(page, "**/v1/leave/types", (route) =>
    route.fulfill({ json: [VACATION] }),
  );
  await mockRoute(page, "**/v1/leave/requests", (route) =>
    route.fulfill({
      status: 409,
      json: {
        status: 409,
        title: "Holiday calendar not set up",
        code: "HOLIDAY_CALENDAR_MISSING",
      },
    }),
  );
  await page.goto("/en/time-off/request");
  const dates = page.locator('input[type="date"]');
  await dates.nth(0).fill("2034-03-06");
  await dates.nth(1).fill("2034-03-07");
  await page.getByRole("button", { name: "Submit Request" }).click();
  await expect(page.locator("main").getByRole("alert")).toContainText(
    "no public holiday calendar for these dates",
  );
  await expect(dates.nth(0)).toHaveValue("2034-03-06");
});
