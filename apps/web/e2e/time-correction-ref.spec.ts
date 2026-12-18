import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { mockRoute, seedProfile } from "./support/mock-api";

// TIM-003: the employee picks the day's punch that is wrong, so the approved
// correction references and replaces it; a missing punch is added without a
// reference.

test.use({ locale: "en-US", timezoneId: "Europe/Madrid" });

const CLOCK_IN = "30000000-0000-4000-8000-000000000001";
const CLOCK_OUT = "30000000-0000-4000-8000-000000000002";

interface Options {
  eventsFail?: boolean;
  createStatus?: number;
  createCode?: string;
}

async function mockTime(page: Page, options: Options = {}) {
  const sent: Record<string, unknown>[] = [];
  const asked: string[] = [];
  const stored: Record<string, unknown>[] = [];
  await mockRoute(page, "**/v1/time/**", (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith("/time/events")) {
      asked.push(url.searchParams.get("date") ?? "");
      if (options.eventsFail) return route.fulfill({ status: 503, json: {} });
      return route.fulfill({
        json: {
          date: url.searchParams.get("date"),
          timeZone: "Europe/Madrid",
          events: [
            {
              id: CLOCK_IN,
              eventType: "clock_in",
              occurredAt: "2026-11-09T08:00:00.000Z",
              source: "web",
              corrected: false,
            },
            {
              id: CLOCK_OUT,
              eventType: "clock_out",
              occurredAt: "2026-11-09T16:00:00.000Z",
              source: "kiosk",
              corrected: false,
            },
          ],
        },
      });
    }
    if (url.pathname.endsWith("/time/corrections")) {
      if (route.request().method() !== "POST") {
        return route.fulfill({ json: stored });
      }
      const body = route.request().postDataJSON() as Record<string, unknown>;
      sent.push(body);
      const status = options.createStatus ?? 201;
      if (status >= 400) {
        return route.fulfill({
          status,
          headers: { "content-type": "application/problem+json" },
          json: {
            type: "about:blank",
            title: "Not Found",
            status,
            code: options.createCode ?? "REF_EVENT_NOT_FOUND",
          },
        });
      }
      const item = {
        id: "40000000-0000-4000-8000-000000000001",
        employeeId: "50000000-0000-4000-8000-000000000001",
        status: "pending",
        refEventId: body["refEventId"] ?? null,
        proposedEventType: body["proposedEventType"],
        proposedOccurredAt: body["proposedOccurredAt"],
        reason: body["reason"],
        approverId: null,
        decidedAt: null,
        decisionReason: null,
        createdEventId: null,
        createdAt: "2026-11-10T09:00:00.000Z",
      };
      stored.push(item);
      return route.fulfill({ status: 201, json: item });
    }
    return route.fulfill({ status: 404, json: {} });
  });
  return { sent, asked };
}

test.beforeEach(async ({ page }) => {
  await seedProfile(page, { role: "employee" });
});

test("corrects the day's clock-in to an earlier time by referencing it", async ({
  page,
}) => {
  const api = await mockTime(page);
  await page.goto("/en/time/corrections?date=2026-11-09");
  const target = page.getByLabel("Punch to correct");
  await expect(target.locator("option")).toHaveText([
    "None: add a missing punch",
    "Clock In at 09:00",
    "Clock Out at 17:00",
  ]);
  expect(api.asked).toContain("2026-11-09");
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  expect(results.violations).toEqual([]);

  await target.selectOption({ label: "Clock In at 09:00" });
  await expect(page.locator("#correction-time")).toHaveValue(
    "2026-11-09T09:00",
  );
  await expect(page.locator("#correction-type")).toHaveValue("clock_in");
  await page.locator("#correction-time").fill("2026-11-09T08:30");
  await page.getByLabel("Mandatory Reason").fill("Started earlier on site");
  await page.getByRole("button", { name: "Submit Correction Request" }).click();

  await expect(
    page.getByRole("cell", { name: "Started earlier on site" }),
  ).toBeVisible();
  expect(api.sent).toEqual([
    {
      refEventId: CLOCK_IN,
      proposedEventType: "clock_in",
      proposedOccurredAt: "2026-11-09T07:30:00.000Z",
      reason: "Started earlier on site",
    },
  ]);
});

test("adds a missing punch without a reference when the day cannot be loaded", async ({
  page,
}) => {
  const api = await mockTime(page, { eventsFail: true, createStatus: 404 });
  await page.goto("/en/time/corrections?date=2026-11-09");
  await expect(
    page.getByText("The day's punches could not be loaded."),
  ).toBeVisible();
  await expect(page.getByLabel("Punch to correct")).toHaveValue("");

  await page.locator("#correction-time").fill("2026-11-09T17:00");
  await page.getByLabel("Mandatory Reason").fill("Forgot to clock out");
  await page.getByRole("button", { name: "Submit Correction Request" }).click();
  await expect(
    page.getByRole("alert").filter({ hasText: "could not be submitted" }),
  ).toHaveText("The correction could not be submitted. Try again.");
  expect(api.sent).toEqual([
    {
      proposedEventType: "clock_out",
      proposedOccurredAt: "2026-11-09T16:00:00.000Z",
      reason: "Forgot to clock out",
    },
  ]);
});

test("explains that a correction cannot record a future time", async ({
  page,
}) => {
  const api = await mockTime(page, {
    createStatus: 422,
    createCode: "CORRECTION_IN_FUTURE",
  });
  await page.goto("/en/time/corrections?date=2026-11-09");
  // A mistyped year: the API refuses it (TIM-003).
  await page.locator("#correction-time").fill("2027-11-09T17:00");
  await page.getByLabel("Mandatory Reason").fill("Forgot to clock out");
  await page.getByRole("button", { name: "Submit Correction Request" }).click();
  await expect(
    page.getByRole("alert").filter({ hasText: "in the future" }),
  ).toHaveText(
    "The time is in the future. A correction can only record a time that has already passed.",
  );
  expect(api.sent).toHaveLength(1);
});
