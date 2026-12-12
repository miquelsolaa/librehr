import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { mockRoute, seedProfile } from "./support/mock-api";

// LEA-003: holidays decide how many leave days a request costs, so removing
// one asks first and cannot be sent twice.

const location = {
  id: "00000000-0000-4000-8000-0000000000b1",
  name: "Example office",
  city: "Barcelona",
  region: "CT",
  country: "ES",
  timezone: "Europe/Madrid",
};

const holiday = {
  id: "00000000-0000-4000-8000-0000000000b2",
  locationId: location.id,
  year: 2026,
  date: "2026-09-11",
  name: "Diada",
  scope: "regional",
};

test("deleting a holiday asks first and sends one request", async ({
  page,
}) => {
  await seedProfile(page, { role: "admin" });
  await mockRoute(page, "**/v1/org/**", (route) =>
    route.fulfill({ json: [location] }),
  );
  let holidays = [holiday];
  const deletes: string[] = [];
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await mockRoute(page, "**/v1/calendar/holidays**", async (route) => {
    if (route.request().method() !== "DELETE") {
      return route.fulfill({ json: holidays });
    }
    deletes.push(route.request().url());
    await held;
    holidays = [];
    return route.fulfill({ json: { success: true } });
  });

  await page.goto("/en/settings/locations");
  await page.getByRole("button", { name: "Holiday Calendar" }).click();
  const remove = page.getByRole("button", { name: "Delete: Diada" });
  await remove.click();
  const confirm = page.getByRole("dialog", { name: "Delete this holiday?" });
  await expect(confirm).toContainText("Diada");
  expect(deletes).toHaveLength(0);
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  expect(results.violations).toEqual([]);

  await confirm.getByRole("button", { name: "Cancel" }).click();
  await expect(confirm).toHaveCount(0);
  expect(deletes).toHaveLength(0);
  await expect(page.getByText("Diada")).toBeVisible();

  await remove.click();
  const confirmDelete = confirm.getByRole("button", { name: "Delete" });
  await confirmDelete.click();
  await expect.poll(() => deletes.length).toBe(1);
  // In flight: the confirmation cannot be sent again.
  await expect(confirmDelete).toBeDisabled();
  release();
  await expect(page.getByText("No holidays configured")).toBeVisible();
  expect(deletes).toHaveLength(1);
});
