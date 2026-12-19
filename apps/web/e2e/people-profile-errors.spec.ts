import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { mockRoute, seedProfile, type MockRoute } from "./support/mock-api";

// EMP-001 / EMP-002 / EMP-004: a failed action on the employee profile must
// say so. A silent failure reads as "saved" or "nothing to show".

const EMPLOYEE = "person-errors";

const profile = {
  id: EMPLOYEE,
  firstName: "Alex",
  lastName: "Example",
  status: "active",
  email: "alex@example.invalid",
  hasNationalId: true,
  hasIban: true,
};

const contact = {
  id: "contact-1",
  fullName: "Sam Example",
  relationship: "Sibling",
  phonePrimary: "+34 600 000 000",
  phoneSecondary: null,
  isPrimary: true,
};

function problem(route: MockRoute, status: number) {
  return route.fulfill({
    status,
    json: { type: "about:blank", title: "Error", status },
    headers: { "content-type": "application/problem+json" },
  });
}

async function mockProfile(page: Page) {
  await seedProfile(page, { role: "admin" });
  await mockRoute(page, `**/v1/employees/${EMPLOYEE}/**`, (route) =>
    route.request().method() === "GET"
      ? route.fulfill({ json: [] })
      : problem(route, 500),
  );
  await mockRoute(page, `**/v1/employees/${EMPLOYEE}`, (route) =>
    route.fulfill({ json: profile }),
  );
  await mockRoute(page, `**/v1/people/${EMPLOYEE}/**`, (route) =>
    route.request().method() === "GET"
      ? route.fulfill({ json: [] })
      : problem(route, 500),
  );
  await mockRoute(page, "**/v1/custom-fields**", (route) =>
    route.fulfill({
      json: [{ id: "field-1", name: "Shirt size", code: "shirt" }],
    }),
  );
}

async function expectAxeClean(page: Page) {
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  expect(results.violations).toEqual([]);
}

test("a failed profile load offers a retry instead of 'not found'", async ({
  page,
}) => {
  await mockProfile(page);
  let calls = 0;
  await mockRoute(page, `**/v1/employees/${EMPLOYEE}`, (route) =>
    ++calls === 1 ? problem(route, 500) : route.fulfill({ json: profile }),
  );
  await page.goto(`/en/people/${EMPLOYEE}`);
  const alert = page.getByRole("main").getByRole("alert");
  await expect(alert).toContainText(
    "The employee profile could not be loaded.",
  );
  await expectAxeClean(page);
  await alert.getByRole("button", { name: "Try again" }).click();
  await expect(
    page.getByRole("heading", { level: 1, name: "Alex Example" }),
  ).toBeVisible();
});

test("a missing employee is reported as not found, without a retry", async ({
  page,
}) => {
  await mockProfile(page);
  await mockRoute(page, `**/v1/employees/${EMPLOYEE}`, (route) =>
    problem(route, 404),
  );
  await page.goto(`/en/people/${EMPLOYEE}`);
  await expect(page.getByText("This employee was not found.")).toBeVisible();
  await expect(
    page.getByRole("main").getByRole("button", { name: "Try again" }),
  ).toHaveCount(0);
});

test("a failed reveal of a sensitive field is announced", async ({ page }) => {
  await mockProfile(page);
  await page.goto(`/en/people/${EMPLOYEE}`);
  await page
    .getByRole("button", { name: /reveal|show/i })
    .first()
    .click();
  await expect(
    page.getByRole("alert").filter({ hasText: "could not be revealed" }),
  ).toBeVisible();
  await expectAxeClean(page);
});

test("a failed offboarding keeps the dialog open with an error", async ({
  page,
}) => {
  await mockProfile(page);
  await page.goto(`/en/people/${EMPLOYEE}`);
  await page.getByRole("button", { name: "Offboard Employee" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.locator("button[type=submit]").click();
  await expect(dialog.getByRole("alert")).toContainText(
    "The employee could not be offboarded.",
  );
  // The pointer still rests on the button; its hover colour is not under test.
  await page.mouse.move(0, 0);
  await expectAxeClean(page);
});

test("offboarding the last admin explains why it was refused", async ({
  page,
}) => {
  await mockProfile(page);
  await mockRoute(page, `**/v1/employees/${EMPLOYEE}/terminate`, (route) =>
    route.fulfill({
      status: 409,
      json: {
        type: "about:blank",
        title: "Conflict",
        status: 409,
        code: "LAST_ADMIN",
      },
      headers: { "content-type": "application/problem+json" },
    }),
  );
  await page.goto(`/en/people/${EMPLOYEE}`);
  await page.getByRole("button", { name: "Offboard Employee" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.locator("button[type=submit]").click();
  await expect(dialog.getByRole("alert")).toHaveText(
    "This person is the organization's only active administrator. Make someone else an administrator first.",
  );
});

test("failed saves of contact details, contacts and custom fields say so", async ({
  page,
}) => {
  await mockProfile(page);
  await page.goto(`/en/people/${EMPLOYEE}`);
  const dialog = page.getByRole("dialog");

  await page.getByRole("button", { name: "Edit contact" }).click();
  await dialog.locator("button[type=submit]").click();
  await expect(dialog.getByRole("alert")).toContainText(
    "Your changes could not be saved.",
  );
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: "Add contact" }).click();
  await dialog.locator("#ec-name").fill("Kim Example");
  await dialog.locator("#ec-phone-prim").fill("+34 600 000 001");
  await dialog.locator("button[type=submit]").click();
  await expect(dialog.getByRole("alert")).toContainText(
    "The contact could not be saved.",
  );
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: "Set field" }).click();
  await dialog.locator("#cf-select-def").selectOption("field-1");
  await dialog.locator("button[type=submit]").click();
  await expect(dialog.getByRole("alert")).toContainText(
    "The value could not be saved.",
  );
});

test("deleting an emergency contact asks first and reports a failure", async ({
  page,
}) => {
  await mockProfile(page);
  const deletes: string[] = [];
  let fail = true;
  let contacts = [contact];
  await mockRoute(
    page,
    `**/v1/people/${EMPLOYEE}/emergency-contacts**`,
    (route) => {
      if (route.request().method() !== "DELETE") {
        return route.fulfill({ json: contacts });
      }
      deletes.push(route.request().url());
      if (fail) return problem(route, 500);
      contacts = [];
      return route.fulfill({ json: { success: true } });
    },
  );
  await page.goto(`/en/people/${EMPLOYEE}`);
  const remove = page.getByRole("button", {
    name: "Delete contact Sam Example",
  });
  await remove.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Sam Example");
  expect(deletes).toHaveLength(0);
  await expectAxeClean(page);

  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toHaveCount(0);
  expect(deletes).toHaveLength(0);

  await remove.click();
  await dialog.getByRole("button", { name: "Delete" }).click();
  await expect(
    page.getByRole("alert").filter({ hasText: "could not be deleted" }),
  ).toBeVisible();
  await expect(page.getByText("Sam Example").first()).toBeVisible();

  fail = false;
  await remove.click();
  await dialog.getByRole("button", { name: "Delete" }).click();
  await expect(page.getByText("No emergency contacts")).toBeVisible();
  expect(deletes).toHaveLength(2);
});
