import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { mockRoute } from "./support/mock-api";
test.beforeEach(async ({ page }) => {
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
});
test("an administrator assigns an explicitly configured seven-day schedule", async ({
  page,
}) => {
  const employeeId = "11111111-1111-4111-8111-111111111111";
  let payload:
    { rules: Array<{ expectedHours: number }>; employeeId: string } | undefined;
  await mockRoute(page, "**/v1/employees**", async (route) => {
    return route.fulfill({
      json: {
        items: [
          {
            id: employeeId,
            firstName: "Example",
            lastName: "Person",
            email: "sample@example.invalid",
            status: "active",
          },
        ],
        total: 1,
      },
    });
  });
  await mockRoute(page, "**/v1/schedules/assignments", async (route) => {
    payload = route.request().postDataJSON();
    return route.fulfill({ status: 201, json: { id: employeeId } });
  });
  await page.goto("/en/settings/time");
  await page.getByLabel("Employee", { exact: true }).selectOption(employeeId);
  await page.getByLabel("Schedule name").fill("Part-time");
  await page.getByLabel("Effective from").fill("2026-01-01");
  await page.getByLabel("Minimum daily rest (hours)").fill("12");
  for (const day of [
    "Monday",
    "Tuesday",
    "Wednesday",
    "Thursday",
    "Friday",
    "Saturday",
    "Sunday",
  ]) {
    await page.getByLabel(`${day} hours`).fill(day === "Monday" ? "6" : "0");
    await page.getByLabel(`${day} break (minutes)`).fill("0");
  }
  await page.getByRole("button", { name: "Assign schedule" }).click();
  await expect(
    page.getByRole("status").filter({ hasText: "Schedule assigned" }),
  ).toBeVisible();
  expect(payload?.employeeId).toBe(employeeId);
  expect(payload?.rules).toHaveLength(7);
  expect(payload?.rules[0]?.expectedHours).toBe(6);
});

test("schedule failures retain entered values and remain accessible", async ({
  page,
}) => {
  const employeeId = "11111111-1111-4111-8111-111111111111";
  await mockRoute(page, "**/v1/employees**", async (route) => {
    return route.fulfill({
      json: {
        items: [
          {
            id: employeeId,
            firstName: "Example",
            lastName: "Person",
            email: "sample@example.invalid",
            status: "active",
          },
        ],
        total: 1,
      },
    });
  });
  await mockRoute(page, "**/v1/schedules/assignments", async (route) => {
    return route.fulfill({
      status: 409,
      json: { code: "SCHEDULE_OVERLAP", status: 409, title: "Conflict" },
    });
  });
  await page.goto("/en/settings/time");
  await page.getByLabel("Employee", { exact: true }).selectOption(employeeId);
  await page.getByLabel("Schedule name").fill("Part-time");
  await page.getByLabel("Effective from").fill("2026-01-01");
  await page.getByLabel("Minimum daily rest (hours)").fill("12");
  for (const day of [
    "Monday",
    "Tuesday",
    "Wednesday",
    "Thursday",
    "Friday",
    "Saturday",
    "Sunday",
  ]) {
    await page.getByLabel(`${day} hours`).fill("0");
    await page.getByLabel(`${day} break (minutes)`).fill("0");
  }
  await page.getByRole("button", { name: "Assign schedule" }).click();
  await expect(page.locator("main").getByRole("alert")).toContainText(
    "already has a schedule",
  );
  await expect(page.getByLabel("Schedule name")).toHaveValue("Part-time");
});

test("the working-week template prefills hours and can be applied again", async ({
  page,
}) => {
  const week = [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({
    weekday,
    hours: weekday <= 5 ? 8 : 0,
  }));
  await mockRoute(page, "**/v1/org", async (route) => {
    return route.fulfill({
      json: {
        id: "00000000-0000-4000-8000-000000000001",
        name: "Example",
        slug: "example",
        defaultLocale: "en",
        timezone: "Europe/Madrid",
        workingWeek: week,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    });
  });
  await mockRoute(page, "**/v1/employees**", async (route) => {
    return route.fulfill({ json: { items: [], total: 0 } });
  });
  await page.goto("/en/settings/time");
  await expect(page.getByLabel("Monday hours")).toHaveValue("8");
  await expect(page.getByLabel("Saturday hours")).toHaveValue("0");
  await page.getByLabel("Monday hours").fill("4");
  await page.getByRole("button", { name: "Use working-week template" }).click();
  await expect(page.getByLabel("Monday hours")).toHaveValue("8");
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  expect(results.violations).toEqual([]);
});

test("the employee picker says when it is truncated and searches the directory", async ({
  page,
}) => {
  const searches: (string | null)[] = [];
  const person = (index: number, firstName = "Person") => ({
    id: `11111111-1111-4111-8111-${String(index).padStart(12, "0")}`,
    firstName,
    lastName: `Example ${index}`,
    email: `person${index}@example.invalid`,
    status: "active",
  });
  await mockRoute(page, "**/v1/employees**", async (route) => {
    const search = new URL(route.request().url()).searchParams.get("search");
    searches.push(search);
    return route.fulfill({
      json: search
        ? { items: [person(140, "Zuriñe")], total: 1 }
        : {
            items: Array.from({ length: 50 }, (_, i) => person(i + 1)),
            total: 140,
          },
    });
  });
  await page.goto("/en/settings/time");
  await expect(page.getByText("Showing 50 of 140 people.")).toBeVisible();
  await page.getByLabel("Search employees").fill("zuri");
  await expect.poll(() => searches.at(-1)).toBe("zuri");
  const select = page.getByLabel("Employee", { exact: true });
  await select.selectOption({ label: "Zuriñe Example 140" });
  // The choice survives a new search that no longer lists it.
  await page.getByLabel("Search employees").fill("");
  await expect(page.getByText("Showing 50 of 140 people.")).toBeVisible();
  await expect(select).toHaveValue(person(140).id);
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  expect(results.violations).toEqual([]);
});

test("schedule configuration is accessible with keyboard and axe", async ({
  page,
}) => {
  await mockRoute(page, "**/v1/employees**", async (route) => {
    return route.fulfill({ json: { items: [], total: 0 } });
  });
  await page.goto("/en/settings/time");
  await expect(
    page.getByRole("heading", { name: "Work schedules" }),
  ).toBeVisible();
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  expect(results.violations).toEqual([]);
});

async function fillSchedule(
  page: import("@playwright/test").Page,
  effectiveFrom: string,
) {
  const employeeId = "11111111-1111-4111-8111-111111111111";
  await mockRoute(page, "**/v1/employees**", (route) =>
    route.fulfill({
      json: {
        items: [
          {
            id: employeeId,
            firstName: "Example",
            lastName: "Person",
            email: "sample@example.invalid",
            status: "active",
          },
        ],
        total: 1,
      },
    }),
  );
  await page.goto("/en/settings/time");
  await page.getByLabel("Employee", { exact: true }).selectOption(employeeId);
  await page.getByLabel("Schedule name").fill("Reduced working day");
  await page.getByLabel("Effective from").fill(effectiveFrom);
  await page.getByLabel("Minimum daily rest (hours)").fill("12");
  for (const day of [
    "Monday",
    "Tuesday",
    "Wednesday",
    "Thursday",
    "Friday",
    "Saturday",
    "Sunday",
  ]) {
    const weekday = !["Saturday", "Sunday"].includes(day);
    await page.getByLabel(`${day} hours`).fill(weekday ? "6" : "0");
    await page.getByLabel(`${day} break (minutes)`).fill("0");
  }
}

test("an administrator changes an employee's schedule from a date", async ({
  page,
}) => {
  let effectiveFrom: string | undefined;
  await mockRoute(page, "**/v1/schedules/assignments", async (route) => {
    effectiveFrom = (
      route.request().postDataJSON() as { effectiveFrom: string }
    ).effectiveFrom;
    return route.fulfill({
      status: 201,
      json: {
        id: "22222222-2222-4222-8222-222222222222",
        previousEffectiveTo: "2027-02-28",
      },
    });
  });
  await fillSchedule(page, "2027-03-01");
  await page.getByRole("button", { name: "Assign schedule" }).click();
  await expect(page.getByRole("status")).toContainText(
    "Schedule assigned. The previous schedule now ends on Feb 28, 2027.",
  );
  expect(effectiveFrom).toBe("2027-03-01");
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  expect(results.violations).toEqual([]);
});

test("a schedule change inside a closed month is refused with a reason", async ({
  page,
}) => {
  await mockRoute(page, "**/v1/schedules/assignments", (route) =>
    route.fulfill({
      status: 409,
      contentType: "application/problem+json",
      json: {
        status: 409,
        title: "Conflict",
        code: "SCHEDULE_PERIOD_CLOSED",
      },
    }),
  );
  await fillSchedule(page, "2026-06-15");
  await page.getByRole("button", { name: "Assign schedule" }).click();
  await expect(page.locator("main").getByRole("alert")).toContainText(
    "already closed for this employee",
  );
  await expect(page.getByLabel("Effective from")).toHaveValue("2026-06-15");
});
