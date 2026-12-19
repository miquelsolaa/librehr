import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { mockRoute } from "./support/mock-api";

// TIM-005: roster changes report rest and maximum-hours warnings. The change
// is saved either way; the shifts page tells the person rostering.
const ALEX = "11111111-1111-4111-8111-111111111111";
const SAM = "22222222-2222-4222-8222-222222222222";
const PATTERN = "33333333-3333-4333-8333-333333333333";

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() =>
    localStorage.setItem(
      "librehr_auth_session",
      JSON.stringify({
        userId: "sample",
        organizationId: "sample",
        email: "sample@example.invalid",
        role: "admin",
        token: "sample",
      }),
    ),
  );
  await mockRoute(page, "**/v1/employees**", (route) =>
    route.fulfill({
      json: {
        items: [
          {
            id: ALEX,
            firstName: "Alex",
            lastName: "Example",
            email: "a@example.invalid",
            status: "active",
          },
          {
            id: SAM,
            firstName: "Sam",
            lastName: "Example",
            email: "s@example.invalid",
            status: "active",
          },
        ],
        total: 2,
      },
    }),
  );
});

async function mockShifts(
  page: Page,
  answer: { generate?: unknown; generateStatus?: number; decide?: unknown },
) {
  await mockRoute(page, "**/v1/shifts/**", (route) => {
    const request = route.request();
    const url = request.url();
    if (url.includes("generate-roster"))
      return route.fulfill({
        status: answer.generateStatus ?? 201,
        json: answer.generate ?? {},
      });
    if (request.method() === "PATCH")
      return route.fulfill({ json: answer.decide ?? {} });
    if (url.includes("/patterns"))
      return route.fulfill({
        json: [{ id: PATTERN, name: "Afternoon then morning", cycleDays: 2 }],
      });
    if (url.includes("/swaps"))
      return route.fulfill({
        json: [
          {
            id: "44444444-4444-4444-8444-444444444444",
            requesterId: ALEX,
            requesterName: "Alex Example",
            targetEmployeeId: SAM,
            targetEmployeeName: "Sam Example",
            requesterDate: "2027-05-04",
            targetDate: "2027-05-04",
            status: "pending",
          },
        ],
      });
    return route.fulfill({ json: [] });
  });
}

test("roster generation lists the working-time warnings it returned", async ({
  page,
}) => {
  await mockShifts(page, {
    generate: {
      count: 4,
      daysGenerated: 4,
      warnings: [
        {
          kind: "minimum_rest",
          employeeId: ALEX,
          date: "2027-04-06",
          previousDate: "2027-04-05",
          restMinutes: 480,
          requiredMinutes: 720,
        },
        {
          kind: "maximum_weekly_hours",
          employeeId: SAM,
          date: "2027-04-05",
          workedMinutes: 2520,
          limitMinutes: 2400,
        },
      ],
      warningCount: 3,
    },
  });
  await page.goto("/en/time/shifts");
  await page.getByRole("button", { name: "Generate Rotational Cycle" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("Employees to assign (2)")).toBeVisible();
  await dialog.getByRole("button", { name: "Confirm" }).click();
  await expect(dialog).toHaveCount(0);

  const panel = page.getByRole("status").filter({
    has: page.getByRole("heading", { name: "Working-time warnings" }),
  });
  await expect(panel).toContainText(
    "Alex Example: the shift on Apr 6, 2027 starts 8h 00m after the previous one ends (12h 00m of rest required).",
  );
  await expect(panel).toContainText(
    "Sam Example: the week starting Apr 5, 2027 has 42h 00m of work (maximum 40h 00m).",
  );
  await expect(panel).toContainText("1 more warning is not shown.");
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  expect(results.violations).toEqual([]);

  await panel.getByRole("button", { name: "Dismiss warnings" }).click();
  await expect(
    page.getByRole("heading", { name: "Working-time warnings" }),
  ).toHaveCount(0);
});

test("an approved swap shows its warnings", async ({ page }) => {
  await mockShifts(page, {
    decide: {
      id: "44444444-4444-4444-8444-444444444444",
      requesterId: ALEX,
      targetEmployeeId: SAM,
      requesterDate: "2027-05-04",
      targetDate: "2027-05-04",
      status: "approved",
      warnings: [
        {
          kind: "minimum_rest",
          employeeId: ALEX,
          date: "2027-05-04",
          previousDate: "2027-05-03",
          restMinutes: 0,
          requiredMinutes: 720,
        },
      ],
      warningCount: 1,
    },
  });
  await page.goto("/en/time/shifts");
  await page.getByRole("button", { name: /^Shift swap requests/ }).click();
  await page
    .getByRole("button", {
      name: "Approve Swap: Alex Example and Sam Example",
    })
    .click();
  await expect(page.locator("main")).toContainText(
    "Alex Example: the shift on May 4, 2027 starts 0h 00m after the previous one ends",
  );
});

test("a failed generation shows an error and no warnings", async ({ page }) => {
  await mockShifts(page, { generateStatus: 503 });
  await page.goto("/en/time/shifts");
  await page.getByRole("button", { name: "Generate Rotational Cycle" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("Employees to assign (2)")).toBeVisible();
  await dialog.getByRole("button", { name: "Confirm" }).click();
  await expect(dialog.getByRole("alert")).toContainText(
    "Could not generate the roster",
  );
  await expect(
    page.getByRole("heading", { name: "Working-time warnings" }),
  ).toHaveCount(0);
});
