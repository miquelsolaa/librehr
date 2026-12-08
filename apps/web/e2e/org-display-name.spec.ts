import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { mockRoute, type MockRoute } from "./support/mock-api";

// ADM-003: the organization display name on the settings page (PATCH /v1/org,
// admin only). Fictional fixtures shaped after the contracts in
// packages/contracts/src. The name lives in a mutable fixture so a reload
// shows what the server actually stored.
const ORG_ID = "00000000-0000-4000-8000-000000000001";
const USER_ID = "00000000-0000-4000-8000-000000000004";
const TIMESTAMP = "2026-01-15T09:00:00.000Z";
const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];
const ORIGINAL_NAME = "Example Org";
const NEW_NAME = "Example Renamed Org";

async function expectNoAxeViolations(page: Page): Promise<void> {
  const results = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
  expect(results.violations).toEqual([]);
}

async function signIn(page: Page, role: "admin" | "employee"): Promise<void> {
  await page.addInitScript((sessionRole) => {
    localStorage.setItem(
      "librehr_auth_session",
      JSON.stringify({
        userId: "00000000-0000-4000-8000-000000000004",
        organizationId: "00000000-0000-4000-8000-000000000001",
        email: "sample@example.invalid",
        role: sessionRole,
        token: "sample-token",
      }),
    );
  }, role);
}

interface OrgState {
  name: string;
}

/**
 * Serves the organization and identity endpoints the shell and settings page
 * read. PATCH /v1/org stores the new name in `state` unless `patchStatus` says
 * otherwise, so the page reflects what the server holds after a reload.
 */
async function mockOrg(
  page: Page,
  state: OrgState,
  options: { role: "admin" | "employee"; patchStatus?: number },
): Promise<void> {
  const org = () => ({
    id: ORG_ID,
    name: state.name,
    slug: "example-org",
    defaultLocale: "en",
    timezone: "Europe/Madrid",
    createdAt: TIMESTAMP,
    updatedAt: TIMESTAMP,
  });
  const json = (route: MockRoute, body: unknown, status = 200) =>
    route.fulfill({
      status,
      contentType:
        status >= 400 ? "application/problem+json" : "application/json",
      body: JSON.stringify(body),
    });

  await mockRoute(page, "**/v1/org", async (route) => {
    if (route.request().method() === "PATCH") {
      if (options.patchStatus && options.patchStatus >= 400) {
        return json(
          route,
          {
            type: "about:blank",
            title: "Validation failed",
            status: options.patchStatus,
          },
          options.patchStatus,
        );
      }
      const body = route.request().postDataJSON() as { name: string };
      state.name = body.name;
      return json(route, org());
    }
    return json(route, org());
  });

  await mockRoute(page, "**/v1/me", (route) =>
    json(route, {
      user: {
        id: USER_ID,
        email: "sample@example.invalid",
        name: "Sample User",
        role: options.role,
        organizationId: ORG_ID,
        twoFactorEnabled: false,
      },
      organization: {
        id: ORG_ID,
        name: state.name,
        slug: "example-org",
        defaultLocale: "en",
        timezone: "Europe/Madrid",
        requireTwoFactor: false,
      },
      permissions: [],
    }),
  );
  await mockRoute(page, "**/v1/notifications", (route) =>
    json(route, { items: [], unreadCount: 0 }),
  );
  await mockRoute(page, "**/v1/edition", (route) =>
    json(route, { edition: "community", licenseStatus: "none", features: [] }),
  );
  await mockRoute(page, "**/v1/time/current-status", (route) =>
    json(route, { status: "clocked_out", lastEvent: null }),
  );
}

async function openSettings(page: Page): Promise<void> {
  await page.goto("/en/settings");
  await expect(
    page.getByRole("heading", { level: 1, name: "Settings", exact: true }),
  ).toBeVisible();
}

test.describe("ADM-003 organization display name (admin)", () => {
  test("admin renames the organization and the new name survives a reload", async ({
    page,
  }) => {
    const state: OrgState = { name: ORIGINAL_NAME };
    await signIn(page, "admin");
    await mockOrg(page, state, { role: "admin" });

    await openSettings(page);
    const nameField = page.getByRole("textbox", { name: "Display name" });
    await expect(nameField).toHaveValue(ORIGINAL_NAME);

    await nameField.fill(NEW_NAME);
    await page.getByRole("button", { name: "Save name" }).click();
    await expect(
      page.getByRole("status").filter({ hasText: "Name saved." }),
    ).toBeVisible();
    expect(state.name).toBe(NEW_NAME);

    await page.reload();
    await expect(
      page.getByRole("textbox", { name: "Display name" }),
    ).toHaveValue(NEW_NAME);
    // The shell copy is hidden on narrow screens (collapsed sidebar), so
    // attachment proves the server-loaded name without needing visibility.
    await expect(
      page.getByText(NEW_NAME, { exact: true }).first(),
    ).toBeAttached();
  });

  test("a one-character name is blocked by the form and never sent", async ({
    page,
  }) => {
    const state: OrgState = { name: ORIGINAL_NAME };
    const patches: string[] = [];
    await signIn(page, "admin");
    await mockOrg(page, state, { role: "admin" });
    page.on("request", (req) => {
      if (req.method() === "PATCH" && req.url().includes("/v1/org")) {
        patches.push(req.url());
      }
    });

    await openSettings(page);
    const nameField = page.getByRole("textbox", { name: "Display name" });
    await nameField.fill("A");
    await page.getByRole("button", { name: "Save name" }).click();

    await expect(nameField).toHaveJSProperty("validity.valid", false);
    await expect(nameField).toBeFocused();
    expect(patches).toEqual([]);
    expect(state.name).toBe(ORIGINAL_NAME);
    await expect(
      page.getByRole("status").filter({ hasText: "Name saved." }),
    ).toHaveCount(0);
  });

  test("a refused save shows the visible error and keeps the old name", async ({
    page,
  }) => {
    const state: OrgState = { name: ORIGINAL_NAME };
    await signIn(page, "admin");
    await mockOrg(page, state, { role: "admin", patchStatus: 422 });

    await openSettings(page);
    const nameField = page.getByRole("textbox", { name: "Display name" });
    await nameField.fill(NEW_NAME);
    await page.getByRole("button", { name: "Save name" }).click();

    await expect(
      page.getByRole("alert").filter({
        hasText:
          "The name could not be saved. Use at least two characters and try again.",
      }),
    ).toBeVisible();
    await expect(
      page.getByRole("status").filter({ hasText: "Name saved." }),
    ).toHaveCount(0);
    expect(state.name).toBe(ORIGINAL_NAME);

    await page.reload();
    await expect(
      page.getByRole("textbox", { name: "Display name" }),
    ).toHaveValue(ORIGINAL_NAME);
  });

  test("the settings page with the name form passes axe", async ({ page }) => {
    const state: OrgState = { name: ORIGINAL_NAME };
    await signIn(page, "admin");
    await mockOrg(page, state, { role: "admin" });

    await openSettings(page);
    await expect(
      page.getByRole("textbox", { name: "Display name" }),
    ).toHaveValue(ORIGINAL_NAME);
    await expectNoAxeViolations(page);
  });
});

test.describe("ADM-003 organization display name (non-admin)", () => {
  test("an employee sees no display name control and cannot save one", async ({
    page,
  }) => {
    const state: OrgState = { name: ORIGINAL_NAME };
    await signIn(page, "employee");
    await mockOrg(page, state, { role: "employee" });

    await openSettings(page);
    // The form renders nothing for non-admins, so the settings page itself
    // is the proof that the page loaded before we assert absence.
    await expect(
      page.getByRole("link", { name: /Teams, projects and areas/ }),
    ).toBeVisible();
    await expect(
      page.getByRole("textbox", { name: "Display name" }),
    ).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Save name" })).toHaveCount(
      0,
    );
    expect(state.name).toBe(ORIGINAL_NAME);
  });
});
