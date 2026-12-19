import AxeBuilder from "@axe-core/playwright";
import { test, expect, type Page } from "@playwright/test";
import { mockRoute, seedProfile } from "./support/mock-api";

// TIM-003/TIM-004/TIM-005: each timesheet day names why it needs review
// (missing clock-out, a clock-out without a clock-in, short rest before the
// day), and a holiday or day of leave expects no hours. The API is mocked;
// it computes the anomalies and expected hours.
const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];

const session = (clockIn: string, clockOut: string, minutes: number) => ({
  clockIn,
  clockOut,
  isOpen: false,
  breaks: [],
  grossDurationMinutes: minutes,
  totalBreakMinutes: 0,
  netWorkedDurationMinutes: minutes,
});

const day = (
  date: string,
  dayOfWeek: number,
  extra: Record<string, unknown>,
) => ({
  date,
  dayOfWeek,
  sessions: [],
  totalWorkedMinutes: 0,
  totalBreakMinutes: 0,
  expectedHours: 8,
  overtimeMinutes: -480,
  hasAnomaly: false,
  anomalies: [],
  ...extra,
});

async function mockTimesheet(
  page: Page,
  timesheet: { status: number; json: unknown },
): Promise<void> {
  await mockRoute(page, "**/v1/time/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/current-status"))
      return route.fulfill({
        json: { status: "clocked_out", lastEvent: null },
      });
    if (path.endsWith("/time-bank"))
      return route.fulfill({ status: 503, json: {} });
    if (path.endsWith("/timesheet")) return route.fulfill(timesheet);
    return route.fulfill({ json: {} });
  });
}

test("names each anomaly and shows no expected hours on a holiday", async ({
  page,
}) => {
  await seedProfile(page, { role: "employee" });
  await mockTimesheet(page, {
    status: 200,
    json: {
      days: [
        day("2026-12-24", 4, {
          sessions: [
            session(
              "2026-12-24T13:00:00.000Z",
              "2026-12-24T21:00:00.000Z",
              480,
            ),
          ],
          totalWorkedMinutes: 480,
          overtimeMinutes: 0,
        }),
        // Christmas: a location holiday, nothing expected.
        day("2026-12-25", 5, { expectedHours: 0, overtimeMinutes: 0 }),
        day("2026-12-28", 1, {
          sessions: [
            session(
              "2026-12-28T05:00:00.000Z",
              "2026-12-28T13:00:00.000Z",
              480,
            ),
          ],
          totalWorkedMinutes: 480,
          overtimeMinutes: 0,
          hasAnomaly: true,
          anomalies: ["unmatched_clock_out", "insufficient_rest"],
        }),
        // Without the optional list, a flagged day reads as a missing clock-out.
        day("2026-12-29", 2, { hasAnomaly: true, anomalies: undefined }),
      ],
      totalWorkedMinutes: 960,
      totalBreakMinutes: 0,
      totalExpectedHours: 24,
      totalOvertimeMinutes: -480,
    },
  });
  await page.goto("/en/time");

  const row = (name: RegExp) => page.getByRole("row").filter({ hasText: name });
  const monday = row(/Dec(ember)? 28/);
  await expect(monday.getByText("Clock-out without clock-in")).toBeVisible();
  await expect(monday.getByText("Short rest before this day")).toBeVisible();
  await expect(monday.getByText("Missing clock-out")).toHaveCount(0);
  await expect(
    row(/Dec(ember)? 29/).getByText("Missing clock-out"),
  ).toBeVisible();
  const christmas = row(/Dec(ember)? 25/);
  await expect(
    christmas.getByRole("cell", { name: "0h", exact: true }),
  ).toBeVisible();
  await expect(christmas.getByText("Short rest before this day")).toHaveCount(
    0,
  );

  const results = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
  expect(results.violations).toEqual([]);
});

test("a failed timesheet shows no anomaly badges or hours", async ({
  page,
}) => {
  await seedProfile(page, { role: "employee" });
  await mockTimesheet(page, { status: 503, json: {} });
  await page.goto("/en/time");
  await expect(
    page.getByText("Your timesheet could not be loaded."),
  ).toBeVisible();
  await expect(page.getByText("Short rest before this day")).toHaveCount(0);
  await expect(page.getByText("Missing clock-out")).toHaveCount(0);
});
