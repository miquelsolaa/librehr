import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { mockRoute, seedProfile } from "./support/mock-api";

const initial = {
  maxDays: 36525,
  policies: [
    {
      category: "time_records",
      retentionDays: 1461,
      defaultDays: 1461,
      legalMinimumDays: 1461,
      enforcementEnabled: false,
    },
    {
      category: "audit_log",
      retentionDays: 1095,
      defaultDays: 1095,
      legalMinimumDays: null,
      enforcementEnabled: true,
    },
  ],
  lastRun: {
    runDate: "2026-03-02",
    enforced: false,
    categories: {
      time_records: {
        retentionDays: 1461,
        cutoffDate: "2022-03-02",
        eligible: 12,
        affected: 0,
      },
    },
  },
};

async function mockSettings(page: Page, fail = false) {
  await seedProfile(page, { role: "admin" });
  await mockRoute(page, "**/v1/settings/retention", (route) => {
    if (route.request().method() === "GET")
      return route.fulfill({ json: initial });
    expect(route.request().postDataJSON()).toEqual({
      periods: [{ category: "time_records", retentionDays: 1500 }],
    });
    if (fail) return route.fulfill({ status: 409, json: { status: 409 } });
    return route.fulfill({
      json: {
        ...initial,
        policies: initial.policies.map((row) =>
          row.category === "time_records"
            ? { ...row, retentionDays: 1500 }
            : row,
        ),
      },
    });
  });
}

test("administrators can review the latest counts and save a reporting period", async ({
  page,
}) => {
  await mockSettings(page);
  await page.goto("/en/settings");
  await page.getByRole("link", { name: /retention/i }).click();
  await expect(
    page.getByRole("heading", { name: "Retention", exact: true }),
  ).toBeVisible();
  await expect(page.getByText("12 eligible")).toBeVisible();
  await expect(page.getByLabel("Audit log")).toBeDisabled();
  const period = page.getByLabel("Working-time records");
  await expect(period).toHaveAttribute("min", "1461");
  await period.fill("1500");
  await page.getByRole("button", { name: "Save periods" }).press("Enter");
  await expect(page.getByText("Retention periods saved.")).toBeVisible();
  await expect(period).toHaveValue("1500");

  const axe = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  expect(axe.violations).toEqual([]);
});

test("a policy that becomes locked keeps the draft visible", async ({
  page,
}) => {
  await mockSettings(page, true);
  await page.goto("/en/settings/retention");
  const section = page.getByRole("region", { name: "Retention periods" });
  const period = section.getByLabel("Working-time records");
  await period.fill("1500");
  await section.getByRole("button", { name: "Save periods" }).click();
  await expect(section.getByRole("alert")).toContainText("locked");
  await expect(period).toHaveValue("1500");
});
