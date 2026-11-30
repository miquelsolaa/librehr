import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { mockRoute } from "./support/mock-api";

// TIM-010: kiosk badges are assigned by HR/admin on the profile page.

const EMPLOYEE = "person-badge";

async function signIn(page: Page, role: "admin" | "employee") {
  await page.addInitScript(
    (r) =>
      localStorage.setItem(
        "librehr_auth_session",
        JSON.stringify({
          userId: r,
          organizationId: "sample",
          email: `${r}@example.invalid`,
          role: r,
          token: "sample",
        }),
      ),
    role,
  );
}

/** Mocks the profile; `onBadge` answers PUT/DELETE /badge. */
async function mockProfile(
  page: Page,
  onBadge: (body: unknown) => { status: number; json: unknown } = (body) => ({
    status: 200,
    json: body,
  }),
): Promise<{ sent: unknown[] }> {
  const sent: unknown[] = [];
  await mockRoute(page, `**/v1/employees/${EMPLOYEE}`, (route) =>
    route.fulfill({
      json: {
        id: EMPLOYEE,
        firstName: "Alex",
        lastName: "Example",
        status: "active",
        email: "alex@example.invalid",
      },
    }),
  );
  await mockRoute(page, `**/v1/people/${EMPLOYEE}/emergency-contacts`, (r) =>
    r.fulfill({ json: [] }),
  );
  await mockRoute(page, `**/v1/people/${EMPLOYEE}/badge`, (route) => {
    const body =
      route.request().method() === "DELETE"
        ? { badgeId: null }
        : (route.request().postDataJSON() as unknown);
    sent.push(body);
    const answer = onBadge(body);
    return route.fulfill({
      status: answer.status,
      json: answer.json,
      ...(answer.status >= 400
        ? { headers: { "content-type": "application/problem+json" } }
        : {}),
    });
  });
  return { sent };
}

test("an administrator assigns a kiosk badge", async ({ page }) => {
  await signIn(page, "admin");
  const { sent } = await mockProfile(page);
  await page.goto(`/en/people/${EMPLOYEE}`);
  await page.getByRole("button", { name: "Set badge" }).click();
  await page.getByLabel("RFID / NFC badge ID").fill("RFID-4091");
  await page.getByRole("button", { name: "Save badge" }).click();
  await expect(
    page.getByRole("status").filter({ hasText: "Badge saved." }),
  ).toBeVisible();
  expect(sent).toEqual([{ badgeId: "RFID-4091" }]);
});

test("a badge held by someone else shows an error and stays accessible", async ({
  page,
}) => {
  await signIn(page, "admin");
  const { sent } = await mockProfile(page, () => ({
    status: 409,
    json: {
      type: "about:blank",
      title: "Conflict",
      status: 409,
      code: "BADGE_TAKEN",
    },
  }));
  await page.goto(`/en/people/${EMPLOYEE}`);
  await page.getByRole("button", { name: "Set badge" }).click();
  const input = page.getByLabel("RFID / NFC badge ID");
  // An email-shaped value is refused in the page and never sent.
  await input.fill("alex@example.invalid");
  await page.getByRole("button", { name: "Save badge" }).click();
  await expect(page.getByRole("alert")).toContainText("cannot look like");
  expect(sent).toEqual([]);
  await input.fill("RFID-4091");
  await page.getByRole("button", { name: "Save badge" }).click();
  await expect(page.getByRole("alert")).toContainText(
    "already assigned to another person",
  );
  await expect(input).toHaveAttribute("aria-invalid", "true");
  await expect(input).toHaveValue("RFID-4091");
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  expect(results.violations).toEqual([]);
});

test("an employee sees no badge control on a profile", async ({ page }) => {
  await signIn(page, "employee");
  await mockProfile(page);
  await page.goto(`/en/people/${EMPLOYEE}`);
  await expect(page.getByRole("button", { name: "Set PIN" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Set badge" })).toHaveCount(0);
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  expect(results.violations).toEqual([]);
});
