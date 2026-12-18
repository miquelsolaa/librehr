import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { mockRoute, seedProfile } from "./support/mock-api";

// WCAG 1.3.1 / 4.1.2 / 1.4.1: every control in the "New template" and
// "Add Holiday" forms is named, and the documents view switcher says which
// view is selected, not only by colour.

const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];
const TIMESTAMP = "2026-01-15T09:00:00.000Z";

async function expectNoAxeViolations(page: Page) {
  const results = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
  expect(results.violations).toEqual([]);
}

test.describe("documents", () => {
  test.beforeEach(async ({ page }) => {
    await seedProfile(page, { role: "admin" });
    await mockRoute(page, "**/v1/employees**", (route) =>
      route.fulfill({ json: { items: [], total: 0, page: 1, pageSize: 50 } }),
    );
    await mockRoute(page, "**/v1/documents**", (route) =>
      route.fulfill({ json: [] }),
    );
  });

  test("the view switcher marks the selected view", async ({ page }) => {
    await mockRoute(page, "**/v1/documents/templates**", (route) =>
      route.fulfill({ json: [] }),
    );
    await page.goto("/en/documents");
    const list = page.getByRole("button", { name: "Document Repository" });
    const templates = page.getByRole("button", {
      name: "Templates & Generation",
    });
    await expect(list).toHaveAttribute("aria-pressed", "true");
    await expect(templates).toHaveAttribute("aria-pressed", "false");
    await templates.click();
    await expect(templates).toHaveAttribute("aria-pressed", "true");
    await expect(list).toHaveAttribute("aria-pressed", "false");
  });

  test("a template is created through named fields", async ({ page }) => {
    const created: unknown[] = [];
    await mockRoute(page, "**/v1/documents/templates**", (route) => {
      if (route.request().method() !== "POST") {
        return route.fulfill({ json: [] });
      }
      const body = route.request().postDataJSON() as Record<string, string>;
      created.push(body);
      return route.fulfill({
        status: 201,
        json: {
          id: "00000000-0000-4000-8000-0000000000c1",
          organizationId: "00000000-0000-4000-8000-000000000001",
          description: null,
          createdAt: TIMESTAMP,
          updatedAt: TIMESTAMP,
          ...body,
        },
      });
    });
    await page.goto("/en/documents");
    await page.getByRole("button", { name: "Templates & Generation" }).click();
    await page.getByRole("button", { name: "New Template" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await expectNoAxeViolations(page);

    await dialog.getByLabel("Template Name").fill("Work certificate");
    await dialog.getByLabel("Category").selectOption("certificates");
    await dialog
      .getByLabel("Template Content (Markdown / Text Format)")
      .fill("{{employee.name}} works here.");
    await dialog.getByRole("button", { name: "Save Template" }).click();
    await expect(
      page.getByText("Document template created successfully."),
    ).toBeVisible();
    expect(created).toEqual([
      {
        name: "Work certificate",
        category: "certificates",
        content: "{{employee.name}} works here.",
      },
    ]);
  });
});

test.describe("holiday calendar", () => {
  const location = {
    id: "00000000-0000-4000-8000-0000000000b1",
    name: "Example office",
    city: "Barcelona",
    region: "CT",
    country: "ES",
    timezone: "Europe/Madrid",
  };

  async function openHolidays(page: Page, fail: boolean) {
    await seedProfile(page, { role: "admin" });
    await mockRoute(page, "**/v1/org/**", (route) =>
      route.fulfill({ json: [location] }),
    );
    const posted: unknown[] = [];
    await mockRoute(page, "**/v1/calendar/holidays**", (route) => {
      if (route.request().method() !== "POST") {
        return route.fulfill({ json: [] });
      }
      posted.push(route.request().postDataJSON());
      return fail
        ? route.fulfill({
            status: 500,
            json: { type: "about:blank", title: "Error", status: 500 },
          })
        : route.fulfill({
            status: 201,
            json: {
              id: "00000000-0000-4000-8000-0000000000b2",
              locationId: location.id,
              year: 2026,
              date: "2026-06-24",
              name: "Sant Joan",
              scope: "company",
            },
          });
    });
    await page.goto("/en/settings/locations");
    await page.getByRole("button", { name: "Holiday Calendar" }).click();
    return posted;
  }

  async function addHoliday(page: Page) {
    const form = page.getByRole("form", { name: "Add Holiday" });
    await form.getByLabel("Holiday Date").fill("2026-06-24");
    await form.getByLabel("Holiday Name").fill("Sant Joan");
    await form.getByLabel("Territorial Scope").selectOption("company");
    await form.getByRole("button", { name: "Add Holiday" }).click();
  }

  test("a holiday is added through named fields", async ({ page }) => {
    const posted = await openHolidays(page, false);
    await expect(page.getByRole("form", { name: "Add Holiday" })).toBeVisible();
    await expectNoAxeViolations(page);
    await addHoliday(page);
    await expect.poll(() => posted.length).toBe(1);
    expect(posted[0]).toMatchObject({
      date: "2026-06-24",
      name: "Sant Joan",
      scope: "company",
    });
  });

  test("a refused holiday reports the failure", async ({ page }) => {
    await openHolidays(page, true);
    await addHoliday(page);
    await expect(page.getByRole("dialog").getByRole("alert")).toHaveText(
      "Could not save this change. Try again.",
    );
  });
});
