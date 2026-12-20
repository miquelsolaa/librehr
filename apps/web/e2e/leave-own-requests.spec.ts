import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { mockRoute, seedProfile } from "./support/mock-api";

// LEA-003 / LEA-004 (audit findings 9, 26): "My Leave Requests" lists only
// the caller's own requests, whatever their role, and the request form says
// why the API refused a request instead of "try again".

const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];
const TYPE_ID = "11111111-1111-4111-8111-111111111111";

const request = (id: string, employeeId: string, startDate: string) => ({
  id,
  employeeId,
  employeeName: "",
  leaveTypeId: TYPE_ID,
  leaveTypeName: "Vacation",
  leaveTypeCode: "VAC",
  leaveTypeColor: "#2f6f4e",
  startDate,
  endDate: startDate,
  halfDayStart: false,
  halfDayEnd: false,
  workingDays: 1,
  status: "approved",
  notes: null,
  approverId: null,
  approverName: null,
  decidedAt: null,
  decisionReason: null,
  createdAt: "2030-01-01T09:00:00.000Z",
});

const own = request(
  "00000000-0000-4000-8000-00000000a001",
  "00000000-0000-4000-8000-00000000e001",
  "2031-05-05",
);
const colleague = request(
  "00000000-0000-4000-8000-00000000a002",
  "00000000-0000-4000-8000-00000000e002",
  "2031-06-09",
);

const emptyBalance = {
  currentBalance: 10,
  totalAccrued: 10,
  totalUsed: 0,
  totalCarryover: 0,
  totalAdjustments: 0,
  totalExpired: 0,
  byType: [],
  entries: [],
};

test.describe("my leave requests", () => {
  test("an admin sees only their own requests, with one cancel action", async ({
    page,
  }) => {
    await seedProfile(page, { role: "admin", name: "Ada Admin" });
    const listQueries: string[] = [];
    await mockRoute(page, "**/v1/leave/**", async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname.endsWith("/balance")) {
        return route.fulfill({ json: emptyBalance });
      }
      if (url.pathname.endsWith("/leave/requests")) {
        listQueries.push(url.search);
        // The organization scope of an admin without the filter.
        const mine = url.searchParams.get("mine") === "true";
        return route.fulfill({ json: mine ? [own] : [own, colleague] });
      }
      return route.fulfill({ json: [] });
    });

    await page.goto("/en/time-off");
    const list = page.getByRole("region", { name: "My Leave Requests" });
    await expect(list.getByRole("listitem")).toHaveCount(1);
    await expect(list.getByRole("button", { name: /Cancel/ })).toHaveCount(1);
    expect(listQueries).toEqual(["?mine=true"]);

    const axe = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
    expect(axe.violations).toEqual([]);
  });

  test("a failed request list is reported, not shown as empty", async ({
    page,
  }) => {
    await seedProfile(page, { role: "admin", name: "Ada Admin" });
    await mockRoute(page, "**/v1/leave/**", async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname.endsWith("/balance")) {
        return route.fulfill({ json: emptyBalance });
      }
      if (url.pathname.endsWith("/leave/requests")) {
        return route.fulfill({ status: 500, body: "error" });
      }
      return route.fulfill({ json: [] });
    });
    await page.goto("/en/time-off");
    await expect(page.getByRole("alert").first()).toBeVisible();
    await expect(page.getByText("No leave requests found.")).toHaveCount(0);
  });
});

test.describe("leave request refusals", () => {
  test.beforeEach(async ({ page }) => {
    await seedProfile(page, { role: "employee", name: "Erin Employee" });
    await mockRoute(page, "**/v1/leave/types", (route) =>
      route.fulfill({
        json: [{ id: TYPE_ID, name: "Vacation", isPaid: true }],
      }),
    );
    await mockRoute(page, "**/v1/leave/blackouts", (route) =>
      route.fulfill({ json: [] }),
    );
  });

  const refusals = [
    {
      status: 400,
      code: "INSUFFICIENT_BALANCE",
      text: "You do not have enough days left for this request.",
    },
    {
      status: 409,
      code: "OVERLAPPING_REQUEST",
      text: "These dates overlap another pending or approved request of yours.",
    },
    {
      status: 400,
      code: "ZERO_DAYS",
      text: "The selected dates contain no working days.",
    },
    {
      status: 500,
      code: "INTERNAL_ERROR",
      text: "The request could not be submitted. Try again.",
    },
  ];

  for (const refusal of refusals) {
    test(`explains ${refusal.code} and keeps the dates`, async ({ page }) => {
      await mockRoute(page, "**/v1/leave/requests", (route) =>
        route.fulfill({
          status: refusal.status,
          contentType: "application/problem+json",
          json: {
            type: "about:blank",
            title: "Refused",
            status: refusal.status,
            code: refusal.code,
          },
        }),
      );
      await page.goto("/en/time-off/request");
      await expect(page.getByRole("option", { name: /Vacation/ })).toHaveCount(
        1,
      );
      const dates = page.locator('input[type="date"]');
      await dates.nth(0).fill("2031-03-03");
      await dates.nth(1).fill("2031-03-04");
      await page.getByRole("button", { name: "Submit Request" }).click();
      await expect(page.locator("main").getByRole("alert")).toContainText(
        refusal.text,
      );
      await expect(dates.nth(0)).toHaveValue("2031-03-03");
    });
  }
});
