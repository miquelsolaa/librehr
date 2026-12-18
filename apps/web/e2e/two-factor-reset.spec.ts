import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { mockRoute, seedProfile, type MockRoute } from "./support/mock-api";

// AUTH-003: an admin resets the lost second factor of another member from
// their profile, after a confirmation.
const EMPLOYEE = "00000000-0000-4000-8000-0000000000e1";
const MEMBER = "00000000-0000-4000-8000-0000000000a1";

const profile = {
  id: EMPLOYEE,
  userId: MEMBER,
  firstName: "Alex",
  lastName: "Example",
  status: "active",
  email: "alex@example.invalid",
  hasNationalId: false,
  hasIban: false,
};

function conflict(route: MockRoute, code: string) {
  return route.fulfill({
    status: 409,
    json: { type: "about:blank", title: "Conflict", status: 409, code },
    headers: { "content-type": "application/problem+json" },
  });
}

async function mockProfile(page: Page, onReset: (route: MockRoute) => unknown) {
  await seedProfile(page, { role: "admin" });
  await mockRoute(page, `**/v1/employees/${EMPLOYEE}/**`, (route) =>
    route.request().url().endsWith("/two-factor/reset")
      ? onReset(route)
      : route.fulfill({ json: [] }),
  );
  await mockRoute(page, `**/v1/employees/${EMPLOYEE}`, (route) =>
    route.fulfill({ json: profile }),
  );
  await mockRoute(page, `**/v1/people/${EMPLOYEE}/**`, (route) =>
    route.fulfill({ json: [] }),
  );
  await mockRoute(page, "**/v1/custom-fields**", (route) =>
    route.fulfill({ json: [] }),
  );
}

test("an admin resets a member's two-factor authentication", async ({
  page,
}) => {
  let calls = 0;
  await mockProfile(page, (route) => {
    calls++;
    return route.fulfill({ json: { sessionsRevoked: 2, tokensRevoked: 1 } });
  });
  await page.goto(`/en/people/${EMPLOYEE}`);
  const card = page.getByRole("region", { name: "Two-factor authentication" });
  await card
    .getByRole("button", { name: "Reset two-factor authentication" })
    .click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Confirm who is asking");
  expect(calls).toBe(0);
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  expect(results.violations).toEqual([]);
  await dialog
    .getByRole("button", { name: "Reset two-factor authentication" })
    .click();
  await expect(card.getByRole("status")).toHaveText(
    "Two-factor authentication reset. They set it up again when they next sign in.",
  );
  expect(calls).toBe(1);
});

test("explains why a member of another organization cannot be reset here", async ({
  page,
}) => {
  await mockProfile(page, (route) =>
    conflict(route, "TWO_FACTOR_RESET_OTHER_ORGANIZATION"),
  );
  await page.goto(`/en/people/${EMPLOYEE}`);
  const card = page.getByRole("region", { name: "Two-factor authentication" });
  await card
    .getByRole("button", { name: "Reset two-factor authentication" })
    .click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Reset two-factor authentication" })
    .click();
  await expect(card.getByRole("alert")).toHaveText(
    "This account also belongs to another organization. Ask the instance operator to reset it.",
  );
});
