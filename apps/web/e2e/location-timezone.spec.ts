import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { mockRoute } from "./support/mock-api";

// ORG-002: a work center's time zone is picked, defaults from the region and
// can be corrected later.
const entityId = "11111111-1111-4111-8111-111111111111";
const site = {
  id: "22222222-2222-4222-8222-222222222222",
  organizationId: "33333333-3333-4333-8333-333333333333",
  legalEntityId: entityId,
  name: "Las Palmas office",
  country: "ES",
  region: "CN",
  city: "Las Palmas",
  timezone: "Europe/Madrid",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

async function signIn(page: Page) {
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
}

test("a Canary Islands work center gets Atlantic time by default", async ({
  page,
}) => {
  await signIn(page);
  let created: Record<string, unknown> | undefined;
  await mockRoute(page, "**/v1/org/**", async (route) => {
    const request = route.request();
    if (request.url().endsWith("legal-entities"))
      return route.fulfill({
        json: [{ id: entityId, name: "Example entity" }],
      });
    if (request.method() === "POST") {
      created = request.postDataJSON() as Record<string, unknown>;
      return route.fulfill({ status: 201, json: site });
    }
    return route.fulfill({ json: [] });
  });
  await page.goto("/en/settings/locations");
  await page.getByRole("button", { name: "Add Work Center" }).click();
  const dialog = page.getByRole("dialog");
  await dialog
    .getByLabel("Legal entity", { exact: true })
    .selectOption(entityId);
  await dialog.locator("#loc-name").fill("Las Palmas office");
  await dialog.locator("#loc-city").fill("Las Palmas");
  await expect(dialog.getByLabel("Time zone")).toHaveValue("Europe/Madrid");
  await dialog.getByLabel("Autonomous Community / Region").selectOption("CN");
  await expect(dialog.getByLabel("Time zone")).toHaveValue("Atlantic/Canary");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect
    .poll(() => created)
    .toMatchObject({ region: "CN", timezone: "Atlantic/Canary" });
});

test("a work center's time zone is corrected through the edit dialog", async ({
  page,
}) => {
  await signIn(page);
  let patched: unknown;
  let current = site;
  await mockRoute(page, "**/v1/org/**", async (route) => {
    const request = route.request();
    if (request.method() === "PATCH") {
      patched = request.postDataJSON();
      current = { ...site, timezone: "Atlantic/Canary" };
      return route.fulfill({ json: current });
    }
    if (request.url().endsWith("/v1/org/locations"))
      return route.fulfill({ json: [current] });
    return route.fulfill({ json: [] });
  });
  await page.goto("/en/settings/locations");
  await page.getByRole("button", { name: "Edit Las Palmas office" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByLabel("Time zone")).toHaveValue("Europe/Madrid");
  const axe = await new AxeBuilder({ page })
    .include("[role=dialog]")
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  expect(axe.violations).toEqual([]);
  await dialog.getByLabel("Time zone").selectOption("Atlantic/Canary");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog).toBeHidden();
  // Only the changed field is sent, so the audit names just that one.
  expect(patched).toEqual({ timezone: "Atlantic/Canary" });
  await expect(page.getByText("Atlantic/Canary")).toBeVisible();
});

test("a refused correction keeps the dialog open with an error", async ({
  page,
}) => {
  await signIn(page);
  await mockRoute(page, "**/v1/org/**", async (route) => {
    const request = route.request();
    if (request.method() === "PATCH")
      return route.fulfill({
        status: 400,
        contentType: "application/problem+json",
        json: { title: "Invalid location details", status: 400 },
      });
    if (request.url().endsWith("/v1/org/locations"))
      return route.fulfill({ json: [site] });
    return route.fulfill({ json: [] });
  });
  await page.goto("/en/settings/locations");
  await page.getByRole("button", { name: "Edit Las Palmas office" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("City").fill("Telde");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog.getByRole("alert")).toContainText(
    "Could not save this change",
  );
  await expect(dialog.getByLabel("City")).toHaveValue("Telde");
});
