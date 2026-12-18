import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { mockRoute, seedProfile } from "./support/mock-api";

// TIM-010: a break taken at the kiosk can be ended there, the success screen
// says what was recorded and the resulting status, and an action that does
// not fit the current status is refused with an explanation.

test.use({ locale: "en-US", timezoneId: "Europe/Madrid" });

type Status = "clocked_out" | "clocked_in" | "on_break";
const AFTER: Record<string, Status> = {
  clock_in: "clocked_in",
  break_start: "on_break",
  break_end: "clocked_in",
  clock_out: "clocked_out",
};
const ALLOWED: Record<Status, string[]> = {
  clocked_out: ["clock_in"],
  clocked_in: ["break_start", "clock_out"],
  on_break: ["break_end", "clock_out"],
};

/** A kiosk API with the server's transition rule; `status` starts clocked in. */
async function mockKiosk(page: Page) {
  const state = { status: "clocked_in" as Status, recorded: [] as string[] };
  await mockRoute(page, "**/v1/time/kiosk/clock", (route) => {
    const { eventType } = route.request().postDataJSON() as {
      eventType: string;
    };
    if (!ALLOWED[state.status].includes(eventType)) {
      return route.fulfill({
        status: 409,
        headers: { "content-type": "application/problem+json" },
        json: {
          type: "about:blank",
          title: "Invalid clock action",
          status: 409,
          code: "INVALID_CLOCK_TRANSITION",
          currentStatus: state.status,
          attempted: eventType,
        },
      });
    }
    state.status = AFTER[eventType]!;
    state.recorded.push(eventType);
    return route.fulfill({
      json: {
        success: true,
        employeeName: "Alex",
        eventType,
        occurredAt: "2026-03-11T12:30:00.000Z",
        newStatus: state.status,
      },
    });
  });
  return state;
}

async function enterPin(page: Page) {
  await page
    .getByLabel("Employee ID, Email, or Badge")
    .fill("alex@example.invalid");
  for (const digit of ["4", "8", "2", "6"]) {
    await page.getByRole("button", { name: digit, exact: true }).click();
  }
}

test.beforeEach(async ({ page }) => {
  await page.clock.install({ time: new Date("2026-03-11T12:30:00.000Z") });
  await seedProfile(page, { role: "admin" });
});

test("a break started at the kiosk is ended there", async ({ page }) => {
  const api = await mockKiosk(page);
  await page.goto("/en/kiosk");
  const main = page.getByRole("main");

  await enterPin(page);
  await main.getByRole("button", { name: "Break", exact: true }).click();
  const done = main.getByRole("status").filter({ hasText: "Alex" });
  await expect(done).toContainText("Recorded: Start Break");
  await expect(done).toContainText("Current status: On break");
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  expect(results.violations).toEqual([]);

  // The terminal returns to idle on its own.
  await page.clock.runFor(6_000);
  await expect(main.getByRole("button", { name: "End break" })).toBeVisible();
  await enterPin(page);
  await main.getByRole("button", { name: "End break" }).click();
  await expect(done).toContainText("Recorded: End Break");
  await expect(done).toContainText("Current status: Clocked in");
  expect(api.recorded).toEqual(["break_start", "break_end"]);
});

test("a clock-in while on a break is refused and explained", async ({
  page,
}) => {
  const api = await mockKiosk(page);
  api.status = "on_break";
  await page.goto("/en/kiosk");
  const main = page.getByRole("main");

  await enterPin(page);
  await main.getByRole("button", { name: "Clock In", exact: true }).click();
  await expect(main.getByRole("alert")).toHaveText(
    "You are on a break. End the break first, or clock out. Nothing was recorded.",
  );
  expect(api.recorded).toEqual([]);
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  expect(results.violations).toEqual([]);

  // The PIN is still entered: the right action goes straight through.
  await main.getByRole("button", { name: "End break" }).click();
  await expect(
    main.getByRole("status").filter({ hasText: "Alex" }),
  ).toContainText("Current status: Clocked in");
  expect(api.recorded).toEqual(["break_end"]);
});
