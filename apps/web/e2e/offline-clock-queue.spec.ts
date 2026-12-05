import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { mockRoute, seedProfile } from "./support/mock-api";

// TIM-001: a clock action taken offline is kept on the device, shown as
// pending, and sent once when the connection is back, dated by the device.

type Body = {
  eventType?: string;
  occurredAt?: string;
  expectedActor?: { userId: string; organizationId: string };
};

const actor = {
  userId: "10000000-0000-4000-8000-000000000001",
  organizationId: "20000000-0000-4000-8000-000000000001",
};

const STATUS_AFTER: Record<string, string> = {
  clock_in: "clocked_in",
  break_end: "clocked_in",
  break_start: "on_break",
  clock_out: "clocked_out",
};

/**
 * A clock API that behaves like the real one for replays: a punch with an
 * `occurredAt` it already has is answered 200 and not recorded again.
 */
async function serveClock(
  page: Page,
  answer: (
    body: Body,
  ) => { status: number; json?: unknown } | "abort" = () => ({
    status: 201,
  }),
) {
  const recorded: Body[] = [];
  const posts: Body[] = [];
  const corrections: Body[] = [];
  await mockRoute(page, "**/v1/time/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/current-status")) {
      const last = recorded.at(-1);
      return route.fulfill({
        json: {
          status: last ? STATUS_AFTER[last["eventType"]!] : "clocked_out",
          lastEvent: null,
        },
      });
    }
    if (path.endsWith("/clock") && route.request().method() === "POST") {
      const body = route.request().postDataJSON() as Body;
      posts.push(body);
      const reply = answer(body);
      if (reply !== "abort" && reply.status >= 400) {
        return route.fulfill({
          status: reply.status,
          json: reply.json ?? {},
          headers: { "content-type": "application/problem+json" },
        });
      }
      const seen = recorded.some(
        (r) =>
          r["occurredAt"] === body["occurredAt"] &&
          r["eventType"] === body["eventType"],
      );
      if (!seen) recorded.push(body);
      // The event is stored but the device never sees the answer.
      if (reply === "abort") return route.abort("connectionreset");
      return route.fulfill({ status: seen ? 200 : 201, json: body });
    }
    if (path.endsWith("/corrections") && route.request().method() === "POST") {
      corrections.push(route.request().postDataJSON() as Body);
      return route.fulfill({ status: 201, json: {} });
    }
    return route.fulfill({ status: 503, json: {} });
  });
  return { recorded, posts, corrections };
}

const main = (page: Page) => page.getByRole("main");

test("a clock-in taken offline is sent exactly once when back online", async ({
  page,
  context,
}) => {
  await seedProfile(page, actor);
  const api = await serveClock(page);
  await page.goto("/en/time");
  const clockIn = main(page).getByRole("button", { name: "Clock In" });
  await expect(clockIn).toBeVisible();

  await context.setOffline(true);
  const before = Date.now();
  await clockIn.click();
  const after = Date.now();

  await expect(
    main(page).getByText("1 clock action is saved on this device"),
  ).toBeVisible();
  await expect(
    main(page).getByRole("button", { name: "Clock Out" }),
  ).toBeVisible();
  expect(api.posts).toHaveLength(0);
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  expect(results.violations).toEqual([]);

  await context.setOffline(false);
  await expect.poll(() => api.posts.length).toBe(1);
  await expect(
    main(page).getByText(/saved on this device|sending .*saved clock action/i),
  ).toHaveCount(0);
  await expect(
    main(page).getByRole("button", { name: "Clock Out" }),
  ).toBeVisible();
  const sent = api.posts[0]!;
  expect(sent["eventType"]).toBe("clock_in");
  expect(sent.expectedActor).toEqual(actor);
  // The device instant of the tap, not the time it was sent.
  const at = Date.parse(sent["occurredAt"]!);
  expect(at).toBeGreaterThanOrEqual(before);
  expect(at).toBeLessThanOrEqual(after);

  await page.reload();
  await expect(
    main(page).getByRole("button", { name: "Clock Out" }),
  ).toBeVisible();
  expect(api.posts).toHaveLength(1);
  expect(api.recorded).toHaveLength(1);
});

test("a punch whose answer was lost is resent with the same instant and recorded once", async ({
  page,
}) => {
  await seedProfile(page, actor);
  let first = true;
  const api = await serveClock(page, () => {
    if (!first) return { status: 201 };
    first = false;
    return "abort";
  });
  await page.goto("/en/time");
  await main(page).getByRole("button", { name: "Clock In" }).click();
  await expect(main(page).getByText("saved on this device")).toBeVisible();

  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect.poll(() => api.posts.length).toBe(2);
  await expect(
    main(page).getByText(/saved on this device|sending .*saved clock action/i),
  ).toHaveCount(0);
  expect(api.posts[1]).toEqual(api.posts[0]);
  expect(api.recorded).toHaveLength(1);
});

test("a punch older than the clock tolerance becomes one correction request", async ({
  page,
  context,
}) => {
  await seedProfile(page, actor);
  const api = await serveClock(page, () => ({
    status: 422,
    json: {
      type: "/problems/time-event-out-of-window",
      title: "Time event out of window",
      status: 422,
      code: "TIME_EVENT_OUT_OF_WINDOW",
    },
  }));
  await page.goto("/en/time");
  const clockIn = main(page).getByRole("button", { name: "Clock In" });
  await expect(clockIn).toBeVisible();
  await context.setOffline(true);
  await clockIn.click();
  await expect(main(page).getByText("saved on this device")).toBeVisible();

  await context.setOffline(false);
  await expect.poll(() => api.corrections.length).toBe(1);
  await expect(
    main(page).getByText(/saved on this device|sending .*saved clock action/i),
  ).toHaveCount(0);
  expect(api.corrections[0]).toMatchObject({
    proposedEventType: "clock_in",
    proposedOccurredAt: api.posts[0]!["occurredAt"],
    expectedActor: actor,
  });
  expect(api.recorded).toHaveLength(0);
});

test("keeps a refused punch queued without creating a correction", async ({
  page,
  context,
}) => {
  await seedProfile(page, actor);
  const api = await serveClock(page, () => ({
    status: 403,
    json: { title: "Forbidden", status: 403, code: "FORBIDDEN" },
  }));
  await page.goto("/en/time");
  const clockIn = main(page).getByRole("button", { name: "Clock In" });
  await expect(clockIn).toBeVisible();
  await context.setOffline(true);
  await clockIn.click();
  await expect(main(page).getByText("saved on this device")).toBeVisible();

  await context.setOffline(false);
  await expect(
    main(page).getByRole("alert").filter({ hasText: "could not be sent" }),
  ).toBeVisible();
  expect(api.posts).toHaveLength(1);
  expect(api.posts[0]?.expectedActor).toEqual(actor);
  expect(api.corrections).toHaveLength(0);
  expect(api.recorded).toHaveLength(0);
});
