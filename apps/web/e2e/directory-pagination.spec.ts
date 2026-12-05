import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { mockRoute, seedProfile } from "./support/mock-api";

test("pages through the directory and resets the page when searching", async ({
  page,
}) => {
  await seedProfile(page, { role: "admin" });
  await mockRoute(page, "**/v1/org/departments", (route) =>
    route.fulfill({ json: [] }),
  );
  await mockRoute(page, "**/v1/org/groups**", (route) =>
    route.fulfill({ json: [] }),
  );
  let pageTwoAttempts = 0;
  let searchPage: string | null = null;
  await mockRoute(page, /\/v1\/employees(?:\?.*)?$/, (route) => {
    const query = new URL(route.request().url()).searchParams;
    const number = Number(query.get("page") ?? 1);
    const searching = query.get("search") === "Amy";
    if (searching) searchPage = query.get("page");
    if (number === 2 && ++pageTwoAttempts === 1)
      return route.fulfill({ status: 503 });
    const firstName = searching ? "Amy" : number === 2 ? "Blair" : "Alex";
    return route.fulfill({
      json: {
        items: [
          {
            id: "sample",
            firstName,
            lastName: "Example",
            email: "sample@example.invalid",
            status: "active",
          },
        ],
        page: number,
        pageSize: 20,
        total: searching ? 1 : 21,
      },
    });
  });
  await page.goto("/en/people");
  await expect(page.getByText("Alex Example")).toBeVisible();

  const pagination = page.getByRole("navigation", { name: "Directory pages" });
  const next = pagination.getByRole("button", { name: "Next page" });
  await next.focus();
  await page.keyboard.press("Enter");
  const loadError = page
    .getByRole("alert")
    .filter({ hasText: "People information could not be loaded." });
  await expect(loadError).toBeVisible();
  await loadError.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByText("Blair Example")).toBeVisible();
  await expect(pagination.getByRole("status")).toHaveText(
    "21–21 of 21 employees",
  );
  await expect(next).toBeDisabled();

  const axe = await new AxeBuilder({ page })
    .include('[aria-label="Directory pages"]')
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  expect(axe.violations).toEqual([]);

  await pagination.getByRole("button", { name: "Previous page" }).click();
  await expect(page.getByText("Alex Example")).toBeVisible();
  await next.click();
  await expect(page.getByText("Blair Example")).toBeVisible();
  await page.getByRole("textbox", { name: /search/i }).fill("Amy");
  await expect(page.getByText("Amy Example")).toBeVisible();
  expect(searchPage).toBe("1");
  await expect(pagination).toHaveCount(0);
});
