import { expect, test, type Page } from "@playwright/test";
import { mockRoute, seedProfile } from "./support/mock-api";

// The shell navigates on the client (no document reload), asks the API for
// the account once, and its notification panel is a keyboard-operable
// disclosure (A11Y-001).

/** Marks the current document, so a full page load is detectable. */
async function markDocument(page: Page): Promise<void> {
  await page.evaluate(() => {
    (window as unknown as { shellMarker?: boolean }).shellMarker = true;
  });
}

const documentKept = (page: Page) =>
  page.evaluate(
    () => (window as unknown as { shellMarker?: boolean }).shellMarker === true,
  );

async function mockNotifications(page: Page): Promise<void> {
  await mockRoute(page, "**/v1/notifications", (route) =>
    route.fulfill({
      json: {
        items: [
          {
            id: "00000000-0000-4000-8000-0000000000c1",
            type: "leave_request",
            title: "Sample notification",
            body: "Sample body",
            read: false,
            createdAt: "2026-11-01T09:00:00.000Z",
          },
        ],
        unreadCount: 1,
      },
    }),
  );
}

test("sidebar links navigate without reloading the page", async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, "The sidebar is desktop-only");
  await seedProfile(page, { role: "admin", name: "Sample Person" });
  await page.goto("/en/home");
  const nav = page.getByRole("navigation", { name: "Main navigation" });
  await expect(nav.getByRole("link", { name: "Home" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await markDocument(page);

  await nav.getByRole("link", { name: "Reports" }).click();
  await expect(page).toHaveURL(/\/en\/reports$/);
  await expect(nav.getByRole("link", { name: "Reports" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(nav.getByRole("link", { name: "Home" })).not.toHaveAttribute(
    "aria-current",
    "page",
  );
  expect(await documentKept(page)).toBe(true);
});

test("the bottom bar, its More panel and the brand navigate without reloading", async ({
  page,
  isMobile,
}) => {
  test.skip(!isMobile, "The bottom bar is mobile-only");
  await seedProfile(page, { role: "admin", name: "Sample Person" });
  await page.goto("/en/home");
  const nav = page.getByRole("navigation", { name: "Mobile navigation" });
  await expect(nav.getByRole("link", { name: "Home" })).toBeVisible();
  await markDocument(page);

  await nav.getByRole("link", { name: "Documents" }).click();
  await expect(page).toHaveURL(/\/en\/documents$/);
  await expect(nav.getByRole("link", { name: "Documents" })).toHaveAttribute(
    "aria-current",
    "page",
  );

  await nav.getByRole("button", { name: "More" }).click();
  await nav.getByRole("link", { name: "Reports" }).click();
  await expect(page).toHaveURL(/\/en\/reports$/);
  // Choosing a destination closes the panel.
  await expect(nav.getByRole("link", { name: "Reports" })).toHaveCount(0);

  await page.getByRole("banner").getByRole("link").first().click();
  await expect(page).toHaveURL(/\/en\/home$/);
  expect(await documentKept(page)).toBe(true);
});

test("the shell asks for the account once and keeps it across pages", async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, "Navigates through the desktop sidebar");
  await seedProfile(page, { role: "admin", name: "Sample Person" });
  let accountRequests = 0;
  page.on("request", (request) => {
    if (
      new URL(request.url()).pathname === "/v1/me" &&
      request.method() === "GET"
    ) {
      accountRequests++;
    }
  });
  // Reports does not ask for the account itself, so every request counted
  // here comes from the shell: the layout and the email banner share one.
  await page.goto("/en/reports");
  const nav = page.getByRole("navigation", { name: "Main navigation" });
  await expect(nav.getByRole("link", { name: "Settings" })).toBeVisible();
  await expect(page.locator("[data-email-verification]")).toHaveCount(1);
  expect(accountRequests).toBe(1);

  // Moving to another page keeps the shell, and with it the answer.
  await nav.getByRole("link", { name: "Onboarding" }).click();
  await expect(page).toHaveURL(/\/en\/onboarding$/);
  await expect(nav.getByRole("link", { name: "Settings" })).toBeVisible();
  const afterNavigation = accountRequests;
  await nav.getByRole("link", { name: "Reports" }).click();
  await expect(page).toHaveURL(/\/en\/reports$/);
  expect(accountRequests).toBe(afterNavigation);
});

test("the notification panel opens, closes with Escape and returns focus", async ({
  page,
}) => {
  await seedProfile(page, { role: "employee", name: "Sample Person" });
  await mockNotifications(page);
  await page.goto("/en/home");
  const bell = page.getByRole("button", { name: "Notifications" });
  await expect(bell).toHaveAttribute("aria-expanded", "false");

  await bell.click();
  await expect(bell).toHaveAttribute("aria-expanded", "true");
  const panelId = await bell.getAttribute("aria-controls");
  expect(panelId).toBeTruthy();
  const panel = page.locator(`[id="${panelId}"]`);
  await expect(panel.getByText("Sample notification")).toBeVisible();

  // From inside the panel, Escape closes it and focus goes back to the bell.
  await panel.getByRole("button", { name: "Mark all read" }).focus();
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  await expect(bell).toHaveAttribute("aria-expanded", "false");
  await expect(bell).toBeFocused();
});

test("a press outside the notification panel closes it", async ({ page }) => {
  await seedProfile(page, { role: "employee", name: "Sample Person" });
  await mockNotifications(page);
  await page.goto("/en/home");
  const bell = page.getByRole("button", { name: "Notifications" });
  await bell.click();
  await expect(page.getByText("Sample notification")).toBeVisible();

  // A press inside keeps it open.
  await page.getByText("Sample body").click();
  await expect(bell).toHaveAttribute("aria-expanded", "true");

  // Empty page area below the panel on both viewports.
  await page.mouse.click(180, 520);
  await expect(page.getByText("Sample notification")).toHaveCount(0);
  await expect(bell).toHaveAttribute("aria-expanded", "false");
});

test("the brand fonts are preloaded from our own origin", async ({ page }) => {
  const fontRequests: string[] = [];
  page.on("request", (request) => {
    if (request.resourceType() === "font") fontRequests.push(request.url());
  });
  await page.goto("/en/sign-in");
  const origin = new URL(page.url()).origin;

  // Both Latin faces are announced in the document head, so the browser
  // fetches them with the page instead of after the stylesheet.
  const preloads = await page
    .locator('link[rel="preload"][as="font"]')
    .evaluateAll((links) =>
      links.map((link) => (link as HTMLLinkElement).href),
    );
  expect(preloads).toHaveLength(2);
  for (const href of preloads) {
    expect(href.startsWith(`${origin}/_next/static/media/`)).toBe(true);
    expect(href.endsWith(".woff2")).toBe(true);
  }

  // The stacks still end in the named families, for scripts beyond Latin.
  const families = await page.evaluate(() => ({
    body: getComputedStyle(document.body).fontFamily,
    title: getComputedStyle(document.querySelector("h1") ?? document.body)
      .fontFamily,
  }));
  expect(families.body).toContain("Inter Variable");
  expect(families.title).toContain("Bricolage Grotesque Variable");

  await page.evaluate(() => document.fonts.ready);
  expect(fontRequests.length).toBeGreaterThan(0);
  expect(fontRequests.filter((url) => !url.startsWith(origin))).toEqual([]);
});
