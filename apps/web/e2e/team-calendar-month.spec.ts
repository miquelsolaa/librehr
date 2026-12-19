import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { mockRoute, seedProfile } from "./support/mock-api";

// LEA-006: the team calendar asks for the viewer's calendar month. East of
// Greenwich, local midnight is still the previous day in UTC, so a range
// built with toISOString() starts a day early and drops the month's last day.
test.use({ timezoneId: "Europe/Madrid" });

function absence(id: string, name: string, day: string) {
  return {
    requestId: `00000000-0000-4000-8000-00000000000${id}`,
    employeeId: "00000000-0000-4000-8000-0000000000e1",
    employeeName: name,
    departmentId: null,
    departmentName: null,
    startDate: day,
    endDate: day,
    halfDayStart: false,
    halfDayEnd: false,
    leaveTypeCode: "vacation",
    leaveTypeName: "Annual leave",
    status: "approved",
  };
}

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-03-15T11:00:00.000Z"));
  await seedProfile(page, { role: "admin" });
  await mockRoute(page, "**/v1/departments**", (route) =>
    route.fulfill({ json: [] }),
  );
  await mockRoute(page, "**/v1/org/groups**", (route) =>
    route.fulfill({ json: [] }),
  );
});

test("asks for the first to the last day of the local month", async ({
  page,
}) => {
  const queries: URLSearchParams[] = [];
  await mockRoute(page, "**/v1/calendar/team-absences**", (route) => {
    queries.push(new URL(route.request().url()).searchParams);
    return route.fulfill({ json: [] });
  });

  await page.goto("/en/time-off/calendar");
  await expect.poll(() => queries.length).toBeGreaterThan(0);
  expect(queries[0]?.get("startDate")).toBe("2026-03-01");
  expect(queries[0]?.get("endDate")).toBe("2026-03-31");

  await page.getByRole("button", { name: "Next month" }).click();
  await expect
    .poll(() => queries.at(-1)?.get("startDate") ?? null)
    .toBe("2026-04-01");
  expect(queries.at(-1)?.get("endDate")).toBe("2026-04-30");
});

test("a slow answer for a previous month does not replace the current one", async ({
  page,
}) => {
  let releaseMarch: () => void = () => undefined;
  const marchHeld = new Promise<void>((resolve) => {
    releaseMarch = resolve;
  });
  let marchAnswered = false;
  await mockRoute(page, "**/v1/calendar/team-absences**", async (route) => {
    const start = new URL(route.request().url()).searchParams.get("startDate");
    if (start?.startsWith("2026-04")) {
      return route.fulfill({
        json: [absence("1", "April Person", "2026-04-10")],
      });
    }
    await marchHeld;
    await route.fulfill({ json: [absence("2", "March Person", "2026-03-10")] });
    marchAnswered = true;
  });

  await page.goto("/en/time-off/calendar");
  await page.getByRole("button", { name: "Next month" }).click();
  await expect(page.getByText("April Person")).toBeVisible();

  releaseMarch();
  await expect.poll(() => marchAnswered).toBe(true);
  await expect(page.getByText("April Person")).toBeVisible();
  await expect(page.getByText("March Person")).toHaveCount(0);
});

test("a masked absence and its dates are shown in the viewer's language", async ({
  page,
}) => {
  await mockRoute(page, "**/v1/calendar/team-absences**", (route) =>
    route.fulfill({
      json: [
        {
          ...absence("3", "Colleague Example", "2026-03-24"),
          endDate: "2026-03-31",
          // How the API masks a colleague's leave type (LEA-006).
          leaveTypeCode: "away",
          leaveTypeName: "Away",
        },
        absence("4", "Own Example", "2026-03-10"),
      ],
    }),
  );

  await page.goto("/ca/time-off/calendar");
  await expect(page.getByText("Colleague Example")).toBeVisible();
  await expect(page.getByText("Away", { exact: true })).toHaveCount(0);
  await expect(page.getByText("Absent", { exact: true })).toBeVisible();
  // The real leave type name is shown as the API sent it.
  await expect(page.getByText("Annual leave", { exact: true })).toBeVisible();
  const [start, end, single] = await page.evaluate(() =>
    ["2026-03-24", "2026-03-31", "2026-03-10"].map((day) =>
      new Intl.DateTimeFormat("ca", {
        dateStyle: "medium",
        timeZone: "UTC",
      }).format(new Date(`${day}T00:00:00Z`)),
    ),
  );
  await expect(page.getByText(`del ${start} al ${end}`)).toBeVisible();
  await expect(page.getByText(single!, { exact: true })).toBeVisible();
  await expect(page.getByText("2026-03-24")).toHaveCount(0);
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  expect(results.violations).toEqual([]);
});
