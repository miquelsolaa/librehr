import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { mockRoute, seedProfile } from "./support/mock-api";

// TIM-001 / TIM-003: a queued punch the API refuses for good must not block
// clocking, and must stay visible until its owner discards or corrects it.

test.use({ timezoneId: "Europe/Madrid" });

type Body = { eventType?: string; occurredAt?: string };

const actor = {
  userId: "10000000-0000-4000-8000-000000000001",
  organizationId: "20000000-0000-4000-8000-000000000001",
};

/** Refuses the first clock request with a state conflict, accepts the rest. */
async function serveClock(page: Page) {
  const posts: Body[] = [];
  const recorded: Body[] = [];
  await mockRoute(page, "**/v1/time/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    const method = route.request().method();
    if (path.endsWith("/current-status")) {
      return route.fulfill({
        json: {
          status: recorded.length % 2 === 1 ? "clocked_in" : "clocked_out",
          lastEvent: null,
        },
      });
    }
    if (path.endsWith("/clock") && method === "POST") {
      const body = route.request().postDataJSON() as Body;
      posts.push(body);
      if (posts.length === 1) {
        return route.fulfill({
          status: 409,
          json: { title: "Conflict", status: 409, code: "CONFLICT" },
          headers: { "content-type": "application/problem+json" },
        });
      }
      recorded.push(body);
      return route.fulfill({ status: 201, json: body });
    }
    if (path.endsWith("/corrections")) return route.fulfill({ json: [] });
    return route.fulfill({ status: 503, json: {} });
  });
  return { posts, recorded };
}

const main = (page: Page) => page.getByRole("main");

test("a refused punch is shown as not recorded and later punches go through", async ({
  page,
  context,
}) => {
  await seedProfile(page, actor);
  const api = await serveClock(page);
  await page.goto("/en/time");
  const clockIn = main(page).getByRole("button", { name: "Clock In" });
  await expect(clockIn).toBeVisible();

  await context.setOffline(true);
  await clockIn.click();
  await expect(main(page).getByText("saved on this device")).toBeVisible();
  await context.setOffline(false);

  const refused = main(page)
    .getByRole("alert")
    .filter({ hasText: "was not recorded" });
  await expect(refused).toContainText("Clock In at");
  expect(api.posts).toHaveLength(1);
  expect(api.recorded).toHaveLength(0);
  // Nothing is waiting any more, and nothing was recorded.
  await expect(main(page).getByText("saved on this device")).toHaveCount(0);
  await expect(clockIn).toBeVisible();
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  expect(results.violations).toEqual([]);

  // The next punch is sent straight away instead of queueing behind it.
  await clockIn.click();
  await expect(
    main(page).getByRole("button", { name: "Clock Out" }),
  ).toBeVisible();
  expect(api.posts).toHaveLength(2);
  expect(api.recorded).toHaveLength(1);
  await expect(refused).toBeVisible();

  // Still there after a reload: it lives on the device until dealt with.
  await page.reload();
  await expect(refused).toBeVisible();
  expect(api.posts).toHaveLength(2);
});

test("a refused punch opens a prefilled correction or is discarded on request", async ({
  page,
  context,
}) => {
  await seedProfile(page, actor);
  const api = await serveClock(page);
  await page.goto("/en/time");
  const clockIn = main(page).getByRole("button", { name: "Clock In" });
  await expect(clockIn).toBeVisible();
  await context.setOffline(true);
  await clockIn.click();
  await expect(main(page).getByText("saved on this device")).toBeVisible();
  await context.setOffline(false);
  const refused = main(page)
    .getByRole("alert")
    .filter({ hasText: "was not recorded" });
  await expect(refused).toBeVisible();

  // The correction form starts from the punch's own local time and type.
  const tapped = new Date(api.posts[0]!.occurredAt!);
  const local = await page.evaluate((ms) => {
    const d = new Date(ms);
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }, tapped.getTime());
  await refused.getByRole("link", { name: "Request a correction" }).click();
  await expect(page).toHaveURL(/\/en\/time\/corrections\?/);
  await expect(page.locator("#correction-time")).toHaveValue(local);
  await expect(page.locator("#correction-type")).toHaveValue("clock_in");

  // Asking for a correction does not remove it; only its owner does.
  await page.goto("/en/time");
  await expect(refused).toBeVisible();
  await refused.getByRole("button", { name: "Discard" }).click();
  const dialog = page.getByRole("dialog", {
    name: "Discard this clock action?",
  });
  await expect(dialog).toContainText("request a correction first");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(refused).toBeVisible();

  await refused.getByRole("button", { name: "Discard" }).click();
  await dialog.getByRole("button", { name: "Discard" }).click();
  // The open dialog hides the page from the accessibility tree, so wait for
  // it to close before reading the notice.
  await expect(dialog).toHaveCount(0);
  await expect(refused).toHaveCount(0);
  await page.reload();
  await expect(clockIn).toBeVisible();
  await expect(refused).toHaveCount(0);
  expect(api.recorded).toHaveLength(0);
});
