import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { mockRoute, seedProfile } from "./support/mock-api";

// LEA-009 (finding 92): a private link calendar apps can subscribe to,
// created, replaced and revoked from the team calendar page.
const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];
const SECRET = `lhrcal_${"a".repeat(43)}`;

test.beforeEach(async ({ page }) => {
  await seedProfile(page, { role: "employee" });
  for (const pattern of [
    "**/v1/departments**",
    "**/v1/org/groups**",
    "**/v1/calendar/team-absences**",
  ]) {
    await mockRoute(page, pattern, (route) => route.fulfill({ json: [] }));
  }
});

test("creates a link, shows it once and revokes it", async ({ page }) => {
  let active = false;
  const calls: string[] = [];
  await mockRoute(page, "**/v1/calendar/subscription", async (route) => {
    const method = route.request().method();
    calls.push(method);
    if (method === "POST") {
      active = true;
      return route.fulfill({
        status: 201,
        json: {
          path: `/v1/calendar/subscription/${SECRET}.ics`,
          createdAt: "2026-12-18T10:00:00.000Z",
        },
      });
    }
    if (method === "DELETE") {
      active = false;
      return route.fulfill({ json: { success: true } });
    }
    return route.fulfill({
      json: {
        active,
        createdAt: active ? "2026-12-18T10:00:00.000Z" : null,
        lastUsedAt: null,
      },
    });
  });
  await page.goto("/en/time-off/calendar");
  const panel = page.getByRole("region", {
    name: "Subscribe from a calendar app",
  });
  await expect(panel).toContainText("You have no calendar link.");
  await panel.getByRole("button", { name: "Create link" }).click();

  const field = panel.getByLabel("Your calendar link");
  await expect(field).toHaveValue(
    new RegExp(`/v1/calendar/subscription/${SECRET}\\.ics$`),
  );
  await expect(panel).toContainText("Last used: never");
  await expect(panel).toContainText("It is not shown again.");
  const axe = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
  expect(axe.violations).toEqual([]);

  await panel.getByRole("button", { name: "Revoke link" }).click();
  await expect(panel.getByRole("status")).toContainText(
    "The calendar link was revoked.",
  );
  await expect(field).toHaveCount(0);
  await expect(panel).toContainText("You have no calendar link.");
  expect(calls.filter((m) => m !== "GET")).toEqual(["POST", "DELETE"]);
});

test("a failed load is explained and can be retried", async ({ page }) => {
  let fails = true;
  await mockRoute(page, "**/v1/calendar/subscription", (route) => {
    if (fails) {
      fails = false;
      return route.fulfill({ status: 500, body: "error" });
    }
    return route.fulfill({
      json: {
        active: true,
        createdAt: "2026-12-01T10:00:00.000Z",
        lastUsedAt: "2026-12-17T10:00:00.000Z",
      },
    });
  });
  await page.goto("/en/time-off/calendar");
  const panel = page.getByRole("region", {
    name: "Subscribe from a calendar app",
  });
  await expect(panel.getByRole("alert")).toContainText("could not be loaded");
  await panel.getByRole("button", { name: "Try again" }).click();
  await expect(panel).toContainText("Link created on");
  await expect(
    panel.getByRole("button", { name: "Create a new link" }),
  ).toBeVisible();
  await expect(panel).toContainText("stops the current one");
});

test("a failed revocation keeps the link and says so", async ({ page }) => {
  await mockRoute(page, "**/v1/calendar/subscription", (route) =>
    route.request().method() === "DELETE"
      ? route.fulfill({ status: 500, body: "error" })
      : route.fulfill({
          json: {
            active: true,
            createdAt: "2026-12-01T10:00:00.000Z",
            lastUsedAt: null,
          },
        }),
  );
  await page.goto("/en/time-off/calendar");
  const panel = page.getByRole("region", {
    name: "Subscribe from a calendar app",
  });
  await panel.getByRole("button", { name: "Revoke link" }).click();
  await expect(panel.getByRole("alert")).toContainText("could not be saved");
  await expect(
    panel.getByRole("button", { name: "Revoke link" }),
  ).toBeVisible();
});
