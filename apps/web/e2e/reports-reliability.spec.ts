import { expect, test } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { mockRoute, seedProfile } from "./support/mock-api";

const summary = {
  periodStart: "2026-11-01",
  periodEnd: "2026-11-30",
  headcount: {
    startingHeadcount: 2,
    endingHeadcount: 3,
    joinersCount: 1,
    leaversCount: 0,
    netChange: 1,
    turnoverRatePercent: 0,
  },
  absences: {
    totalAbsentDays: 0,
    totalPlannedWorkingDays: 60,
    absenceRatePercent: 0,
    byCategory: {},
  },
};

test("signed-out reports do not show sample figures", async ({ page }) => {
  await page.goto("/en/reports");
  await expect(page.getByText("Sign in to view reports.")).toBeVisible();
  await expect(page.getByText("14", { exact: true })).toHaveCount(0);
});

test("malformed HR summary results show an error without displaying figures", async ({
  page,
}) => {
  await seedProfile(page, { role: "admin" });
  await mockRoute(page, "**/v1/reports/summary?**", (route) =>
    route.fulfill({ json: summary }),
  );
  await page.goto("/en/reports");
  const section = page.getByRole("region", { name: "HR summary" });
  await section.getByLabel("Start date").fill("2026-11-01");
  await section.getByLabel("End date").fill("2026-11-30");
  await section.getByRole("button", { name: "Show summary" }).click();
  await expect(section.getByRole("alert")).toContainText("could not be loaded");
  await expect(section.getByText("Overtime hours")).toHaveCount(0);
});

test("shows HR summary totals and marks withheld department figures", async ({
  page,
}) => {
  await seedProfile(page, { role: "admin" });
  await mockRoute(page, "**/v1/reports/summary?**", (route) =>
    route.fulfill({
      json: {
        periodStart: "2026-11-01",
        periodEnd: "2026-11-30",
        turnover: {
          ...summary.headcount,
          leaversByGroup: {
            voluntary: 0,
            involuntary: 0,
            end_of_contract: 0,
            retirement: 0,
            other: 0,
          },
          voluntaryTurnoverRatePercent: 0,
        },
        overtime: {
          employees: 3,
          employeesWithoutSchedule: 1,
          employeesWithOvertime: 1,
          workedMinutes: 600,
          expectedMinutes: 480,
          overtimeMinutes: 120,
          undertimeMinutes: 0,
        },
        absences: {
          employees: 3,
          plannedDays: 60,
          absentDays: 3,
          absenceRatePercent: 5,
          byCategory: null,
          byDepartment: [
            {
              departmentId: "10000000-0000-4000-8000-000000000001",
              departmentName: "Support",
              employees: 3,
              suppressed: true,
              plannedDays: null,
              absentDays: null,
              absenceRatePercent: null,
            },
          ],
        },
        minGroupSize: 5,
      },
    }),
  );
  await page.goto("/en/reports");
  const section = page.getByRole("region", { name: "HR summary" });
  await section.getByLabel("Start date").fill("2026-11-01");
  await section.getByLabel("End date").fill("2026-11-30");
  await section.getByRole("button", { name: "Show summary" }).press("Enter");
  await expect(section.getByText("5%", { exact: true })).toBeVisible();
  await expect(
    section.getByRole("listitem").filter({ hasText: "Support" }),
  ).toContainText("Withheld");
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  expect(results.violations).toEqual([]);
});

test("downloads the selected monthly format", async ({ page }) => {
  await seedProfile(page, { role: "admin" });
  await mockRoute(page, "**/v1/reports/gestoria/export?**", (route) => {
    const params = new URL(route.request().url()).searchParams;
    expect(params.get("periodYearMonth")).toBe("2026-11");
    expect(params.get("format")).toBe("xlsx");
    return route.fulfill({
      contentType:
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      body: "test",
    });
  });
  await page.goto("/en/reports");
  await page.getByLabel("Month (required)").fill("2026-11");
  await page.getByLabel("File format").selectOption("xlsx");
  const [file] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: "Download export" }).click(),
  ]);
  expect(file.suggestedFilename()).toBe("gestoria-2026-11.xlsx");
});

test("keeps the selected month when a gestoría export fails", async ({
  page,
}) => {
  await seedProfile(page, { role: "admin" });
  await mockRoute(page, "**/v1/reports/gestoria/export?**", (route) =>
    route.fulfill({ status: 409 }),
  );
  await page.goto("/en/reports");
  const month = page.getByLabel("Month (required)");
  await month.fill("2026-11");
  await page.getByRole("button", { name: "Download export" }).click();
  await expect(
    page
      .getByRole("region", { name: "Gestoría Payroll Export" })
      .getByRole("alert"),
  ).toContainText("could not be downloaded");
  await expect(month).toHaveValue("2026-11");
});

test("administrators can request a scoped headcount report", async ({
  page,
}) => {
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
  await mockRoute(page, "**/v1/reports/headcount?**", (route) =>
    route.fulfill({
      json: {
        periodStart: "2026-01-01",
        periodEnd: "2026-12-31",
        headcount: summary.headcount,
      },
    }),
  );
  await page.goto("/en/reports");
  await page
    .getByRole("region", { name: "Headcount report" })
    .getByLabel("Start date")
    .fill("2026-01-01");
  await page
    .getByRole("region", { name: "Headcount report" })
    .getByLabel("End date")
    .fill("2026-12-31");
  await page.getByRole("button", { name: "Show headcount" }).click();
  await expect(page.getByText("Ending headcount")).toBeVisible();
  await expect(page.getByText("3", { exact: true })).toBeVisible();
});

test("headcount errors are visible and do not display figures", async ({
  page,
}) => {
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
  await mockRoute(page, "**/v1/reports/headcount?**", (route) =>
    route.fulfill({ status: 409 }),
  );
  await page.goto("/en/reports");
  await page
    .getByRole("region", { name: "Headcount report" })
    .getByLabel("Start date")
    .fill("2026-01-01");
  await page
    .getByRole("region", { name: "Headcount report" })
    .getByLabel("End date")
    .fill("2026-12-31");
  await page.getByRole("button", { name: "Show headcount" }).click();
  await expect(page.locator("main").getByRole("alert")).toContainText(
    "could not be loaded",
  );
  await expect(page.getByText("Ending headcount")).toHaveCount(0);
});

test("headcount CSV download reports an export failure without hiding the report", async ({
  page,
}) => {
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
  await mockRoute(page, "**/v1/reports/headcount?**", (route) =>
    route.fulfill({
      json: {
        periodStart: "2026-01-01",
        periodEnd: "2026-12-31",
        headcount: summary.headcount,
      },
    }),
  );
  await mockRoute(page, "**/v1/reports/headcount/export?**", (route) =>
    route.fulfill({ status: 503 }),
  );
  await page.goto("/en/reports");
  await page
    .getByRole("region", { name: "Headcount report" })
    .getByLabel("Start date")
    .fill("2026-01-01");
  await page
    .getByRole("region", { name: "Headcount report" })
    .getByLabel("End date")
    .fill("2026-12-31");
  await page.getByRole("button", { name: "Show headcount" }).click();
  await page.getByRole("button", { name: "Download headcount CSV" }).click();
  await expect(page.locator("main").getByRole("alert")).toContainText(
    "could not be downloaded",
  );
  await expect(page.getByText("Ending headcount")).toBeVisible();
});

test("headcount CSV can be downloaded", async ({ page }) => {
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
  await mockRoute(page, "**/v1/reports/headcount?**", (route) =>
    route.fulfill({
      json: {
        periodStart: "2026-01-01",
        periodEnd: "2026-12-31",
        headcount: summary.headcount,
      },
    }),
  );
  await mockRoute(page, "**/v1/reports/headcount/export?**", (route) =>
    route.fulfill({
      contentType: "text/csv",
      body: "headcount\r\n3\r\n",
    }),
  );
  await page.goto("/en/reports");
  await page
    .getByRole("region", { name: "Headcount report" })
    .getByLabel("Start date")
    .fill("2026-01-01");
  await page
    .getByRole("region", { name: "Headcount report" })
    .getByLabel("End date")
    .fill("2026-12-31");
  await page.getByRole("button", { name: "Show headcount" }).click();
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: "Download headcount CSV" }).click(),
  ]);
  expect(download.suggestedFilename()).toBe(
    "headcount-2026-01-01-2026-12-31.csv",
  );
  expect(await download.failure()).toBeNull();
});
