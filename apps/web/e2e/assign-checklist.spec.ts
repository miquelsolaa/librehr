import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { mockRoute } from "./support/mock-api";

const employeeId = "00000000-0000-0000-0000-000000000022";
const templateId = "00000000-0000-0000-0000-000000000033";

test("assigns an offboarding checklist and preserves inputs on failure", async ({
  page,
}) => {
  await page.addInitScript(() =>
    localStorage.setItem(
      "librehr_auth_session",
      JSON.stringify({
        userId: "admin",
        organizationId: "example",
        email: "admin@example.invalid",
        role: "admin",
      }),
    ),
  );
  await mockRoute(page, `**/v1/employees/${employeeId}`, (route) =>
    route.fulfill({
      json: {
        id: employeeId,
        firstName: "Alex",
        lastName: "Example",
        status: "active",
      },
    }),
  );
  await mockRoute(
    page,
    `**/v1/people/${employeeId}/emergency-contacts`,
    (route) => route.fulfill({ json: [] }),
  );

  let templateAttempts = 0;
  await mockRoute(page, "**/v1/checklists/templates", (route) => {
    templateAttempts++;
    if (templateAttempts === 1) return route.fulfill({ status: 503 });
    return route.fulfill({
      json: [{ id: templateId, type: "offboarding", name: "Return equipment" }],
    });
  });
  const requests: unknown[] = [];
  await mockRoute(page, "**/v1/checklists/instances", (route) => {
    requests.push(route.request().postDataJSON());
    if (requests.length === 1) return route.fulfill({ status: 503 });
    return route.fulfill({ status: 201, json: { id: templateId } });
  });

  await page.goto(`/en/people/${employeeId}`);
  const trigger = page.getByRole("button", { name: "Assign checklist" });
  await trigger.focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Assign checklist" });
  await expect(dialog.getByRole("alert")).toHaveText(
    "Checklist templates could not be loaded.",
  );
  await dialog.getByRole("button", { name: "Try again" }).click();
  const select = dialog.getByLabel("Checklist template");
  await select.selectOption({ label: "Offboarding · Return equipment" });
  const baseDate = dialog.getByLabel("Start or end date");
  await baseDate.fill("2026-12-10");
  const submit = dialog.getByRole("button", { name: "Assign checklist" });
  await submit.click();
  await expect(dialog.getByRole("alert")).toHaveText(
    "The checklist could not be assigned. Try again.",
  );
  await expect(select).toHaveValue(templateId);
  await expect(baseDate).toHaveValue("2026-12-10");

  const axe = await new AxeBuilder({ page })
    .include('[role="dialog"]')
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  expect(axe.violations).toEqual([]);

  await submit.click();
  await expect(dialog.getByRole("status")).toHaveText("Checklist assigned.");
  await expect(
    dialog.getByRole("link", { name: "View checklists" }),
  ).toHaveAttribute("href", "/en/onboarding");
  expect(requests).toEqual([
    { employeeId, templateId, baseDate: "2026-12-10" },
    { employeeId, templateId, baseDate: "2026-12-10" },
  ]);
});
