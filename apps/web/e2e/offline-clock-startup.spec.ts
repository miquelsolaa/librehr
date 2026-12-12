import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { mockRoute } from "./support/mock-api";

const owner = {
  userId: "10000000-0000-4000-8000-000000000001",
  organizationId: "20000000-0000-4000-8000-000000000001",
};
const profile = {
  ...owner,
  email: "offline-test@example.invalid",
  name: "Synthetic Offline Employee",
  role: "employee",
};

test("TIM-001: a fresh offline tab can clock and only the same account can send the punch", async ({
  page,
  context,
}) => {
  let sessionOwner = owner;
  const accepted: unknown[] = [];
  const attempts: unknown[] = [];
  await mockRoute(context, "**/v1/me", (route) =>
    route.fulfill({
      json: {
        user: {
          ...profile,
          id: sessionOwner.userId,
          organizationId: sessionOwner.organizationId,
        },
        emailVerified: true,
      },
    }),
  );
  await mockRoute(context, "**/v1/time/current-status", (route) =>
    route.fulfill({
      json: {
        status: accepted.length ? "clocked_in" : "clocked_out",
        lastEvent: null,
      },
    }),
  );
  await mockRoute(context, "**/v1/time/clock", (route) => {
    const body = route.request().postDataJSON();
    attempts.push(body);
    if (JSON.stringify(body.expectedActor) !== JSON.stringify(sessionOwner)) {
      return route.fulfill({
        status: 403,
        json: { status: 403, code: "FORBIDDEN", title: "Forbidden" },
      });
    }
    accepted.push(body);
    return route.fulfill({ status: 201, json: body });
  });

  await page.goto("/en/time");
  await page.evaluate(
    (value) =>
      localStorage.setItem("librehr_auth_session", JSON.stringify(value)),
    profile,
  );
  // A cache left by a release that numbered its cache by hand.
  await page.evaluate(async () => {
    await caches.open("librehr-offline-clock-1");
  });
  await page.reload();
  await expect(
    page.getByRole("main").getByRole("button", { name: "Clock In" }),
  ).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(() => Boolean(navigator.serviceWorker.controller)),
    )
    .toBe(true);
  await expect
    .poll(() =>
      page.evaluate(() => localStorage.getItem("librehr_offline_clock_status")),
    )
    .not.toBeNull();

  // Exercise an authenticated navigation and clock request under the active
  // worker before inspecting its cache.
  await page.reload();
  await expect(
    page.getByRole("main").getByRole("button", { name: "Clock In" }),
  ).toBeVisible();

  const startUrl = await page.evaluate(async () => {
    const manifest = await fetch("/manifest.webmanifest").then((response) =>
      response.json(),
    );
    return manifest.start_url as string;
  });
  // One cache, named after a fingerprint of the offline clock's files; the
  // older cache is gone.
  await expect
    .poll(() => page.evaluate(() => caches.keys()))
    .toEqual([expect.stringMatching(/^librehr-offline-clock-[0-9a-f]{16}$/)]);
  const worker = await page.request.get("/offline-clock-sw.js");
  expect(worker.headers()["content-type"]).toContain("text/javascript");
  expect(worker.headers()["cache-control"]).toContain("no-cache");
  expect(await worker.text()).not.toContain("__OFFLINE_CLOCK_VERSION__");
  expect(
    (await (await page.request.get("/manifest.webmanifest")).json()).start_url,
  ).toBe("/");
  const cachePaths = await page.evaluate(async () =>
    (
      await Promise.all(
        (await caches.keys()).map(async (key) =>
          (await caches.open(key)).keys(),
        ),
      )
    )
      .flat()
      .map((request) => new URL(request.url).pathname)
      .sort(),
  );
  expect(cachePaths).toEqual([
    "/offline-clock/client.js",
    "/offline-clock/screen/ca.html",
    "/offline-clock/screen/en.html",
    "/offline-clock/screen/es.html",
    "/offline-clock/storage.js",
    "/offline-clock/style.css",
  ]);

  await page.close();
  await context.setOffline(true);
  const installed = await context.newPage();
  await installed.goto(startUrl);
  await expect(
    installed.getByRole("heading", { name: "Fitxatge sense connexió" }),
  ).toBeVisible();
  await installed.close();
  const offline = await context.newPage();
  await offline.goto("/en/home");
  await expect(
    offline.getByRole("heading", { name: "Offline clock" }),
  ).toBeVisible();
  await expect(offline.getByText(profile.name)).toHaveCount(0);
  await expect(offline.getByText(profile.email)).toHaveCount(0);
  await offline.getByRole("button", { name: "Clock In" }).click();
  // The pending paragraph starts hidden and only appears after IndexedDB commits.
  await expect(offline.getByText("saved on this device")).toBeVisible();
  await offline.reload();
  await expect(
    offline.getByRole("button", { name: "Clock Out" }),
  ).toBeVisible();
  expect(attempts).toEqual([]);
  expect(
    (
      await new AxeBuilder({ page: offline })
        .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
        .analyze()
    ).violations,
  ).toEqual([]);

  sessionOwner = {
    ...owner,
    organizationId: "20000000-0000-4000-8000-000000000002",
  };
  await context.setOffline(false);
  await expect(offline).toHaveURL(/\/en\/time$/);
  await expect(
    offline.getByRole("main").getByText("could not be sent"),
  ).toBeVisible();
  expect(accepted).toEqual([]);

  sessionOwner = owner;
  await offline
    .getByRole("alert")
    .filter({ hasText: "could not be sent" })
    .getByRole("button", { name: "Try again" })
    .click();
  await expect.poll(() => accepted.length).toBe(1);
  expect(accepted[0]).toMatchObject({
    eventType: "clock_in",
    expectedActor: owner,
  });
  expect(attempts[1]).toEqual(attempts[0]);
});

const unavailableCases = ["another account", "expired status"] as const;
for (const reason of unavailableCases) {
  test(`TIM-001: a fresh offline tab hides clock controls with ${reason}`, async ({
    page,
    context,
  }) => {
    await mockRoute(page, "**/v1/me", (route) =>
      route.fulfill({
        json: { user: { ...profile, id: owner.userId }, emailVerified: true },
      }),
    );
    await mockRoute(page, "**/v1/time/current-status", (route) =>
      route.fulfill({ json: { status: "on_break", lastEvent: null } }),
    );
    await page.goto("/en/home");
    await page.evaluate(
      (value) =>
        localStorage.setItem("librehr_auth_session", JSON.stringify(value)),
      profile,
    );
    await page.reload();
    await expect
      .poll(() =>
        page.evaluate(() => Boolean(navigator.serviceWorker.controller)),
      )
      .toBe(true);
    await expect
      .poll(() =>
        page.evaluate(() =>
          localStorage.getItem("librehr_offline_clock_status"),
        ),
      )
      .not.toBeNull();

    await page.close();
    await context.setOffline(true);
    const offline = await context.newPage();
    await offline.addInitScript(
      ({ reason, profile }) => {
        if (reason === "another account") {
          localStorage.setItem(
            "librehr_auth_session",
            JSON.stringify({
              ...profile,
              organizationId: "20000000-0000-4000-8000-000000000002",
            }),
          );
        } else {
          const key = "librehr_offline_clock_status";
          localStorage.setItem(
            key,
            JSON.stringify({
              ...JSON.parse(localStorage.getItem(key) ?? "{}"),
              expiresAt: Date.now() - 1,
            }),
          );
        }
      },
      { reason, profile },
    );
    await offline.goto("/en/time");
    await expect(
      offline.getByText("Open LibreHR online to set up offline clocking."),
    ).toBeVisible();
    await expect(offline.getByRole("button")).toHaveCount(0);
    if (reason === "expired status") {
      await expect
        .poll(() =>
          offline.evaluate(() =>
            localStorage.getItem("librehr_offline_clock_status"),
          ),
        )
        .toBeNull();
    }
  });
}

test("TIM-001: a delayed identity response cannot restore an older clock status", async ({
  page,
  context,
}) => {
  let releaseIdentity!: () => void;
  const delayedIdentity = new Promise<void>((resolve) => {
    releaseIdentity = resolve;
  });
  let hold = true;
  let waiting = 0;
  let clockedIn = false;
  await mockRoute(page, "**/v1/me", async (route) => {
    if (hold) {
      waiting++;
      await delayedIdentity;
    }
    await route.fulfill({
      json: { user: { ...profile, id: owner.userId }, emailVerified: true },
    });
  });
  await mockRoute(page, "**/v1/time/current-status", (route) =>
    route.fulfill({
      json: {
        status: clockedIn ? "clocked_in" : "clocked_out",
        lastEvent: null,
      },
    }),
  );
  await mockRoute(page, "**/v1/time/clock", (route) => {
    clockedIn = true;
    return route.fulfill({ status: 201, json: {} });
  });

  await page.addInitScript(
    (value) =>
      localStorage.setItem("librehr_auth_session", JSON.stringify(value)),
    profile,
  );
  await page.goto("/en/time");
  const main = page.getByRole("main");
  await expect(main.getByRole("button", { name: "Clock In" })).toBeVisible();
  // The shell and the account banner both check /me. Hold every initial
  // response; the number of checks is not fixed, so wait for at least two.
  await expect.poll(() => waiting).toBeGreaterThanOrEqual(2);

  hold = false;
  await main.getByRole("button", { name: "Clock In" }).click();
  await expect(main.getByRole("button", { name: "Clock Out" })).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(() => Boolean(navigator.serviceWorker.controller)),
    )
    .toBe(true);
  await expect
    .poll(() =>
      page.evaluate(() => localStorage.getItem("librehr_offline_clock_status")),
    )
    .toContain('"status":"clocked_in"');

  const pendingIdentity = page.waitForResponse("**/v1/me");
  releaseIdentity();
  await (await pendingIdentity).finished();
  await page.close();

  await context.setOffline(true);
  const reopened = await context.newPage();
  await reopened.goto("/en/time");
  await expect(
    reopened.getByRole("button", { name: "Clock Out" }),
  ).toBeVisible();
});
