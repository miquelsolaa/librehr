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

test("failed roster loading shows an error and can be retried", async ({
  page,
}) => {
  let fail = true;
  await mockRoute(page, "**/v1/shifts/**", async (route) => {
    if (fail && route.request().url().includes("assignments"))
      return route.fulfill({ status: 503 });
    return route.fulfill({ json: [] });
  });
  await mockRoute(page, "**/v1/employees**", (route) =>
    route.fulfill({ json: { items: [], total: 0 } }),
  );
  await page.goto("/en/time/shifts");
  await expect(page.locator("main").getByRole("alert")).toContainText(
    "Could not load shifts",
  );
  fail = false;
  await page.locator("main").getByRole("button", { name: "Try again" }).click();
  await expect(page.locator("main").getByRole("alert")).toHaveCount(0);
});

test("failed shift swap shows an error and preserves the reason", async ({
  page,
}) => {
  await mockRoute(page, "**/v1/shifts/**", async (route) => {
    if (route.request().method() === "POST")
      return route.fulfill({ status: 503 });
    return route.fulfill({ json: [] });
  });
  await mockRoute(page, "**/v1/employees**", (route) =>
    route.fulfill({
      json: {
        items: [
          {
            id: "one",
            firstName: "Alex",
            lastName: "Example",
            email: "a@example.invalid",
            status: "active",
          },
          {
            id: "two",
            firstName: "Sam",
            lastName: "Example",
            email: "s@example.invalid",
            status: "active",
          },
        ],
        total: 2,
      },
    }),
  );
  await page.goto("/en/time/shifts");
  await page.getByRole("button", { name: "Request Shift Swap" }).click();
  const dialog = page.getByRole("dialog");
  // The colleague list loads asynchronously; until it does, the required
  // select is empty and the browser blocks the submit without an alert.
  await expect(dialog.getByLabel("Colleague to swap with")).toHaveValue("two");
  await dialog
    .getByPlaceholder("e.g. Personal family appointment")
    .fill("Family appointment");
  await dialog.getByRole("button", { name: "Confirm" }).click();
  await expect(dialog.getByRole("alert")).toContainText(
    "Could not request the shift swap",
  );
  await expect(
    dialog.getByPlaceholder("e.g. Personal family appointment"),
  ).toHaveValue("Family appointment");
});

test("the roster and the generator cover employees beyond the first page", async ({
  page,
}) => {
  const people = Array.from({ length: 120 }, (_, i) => ({
    id: `emp-${i + 1}`,
    firstName: "Person",
    lastName: String(i + 1),
    email: `p${i + 1}@example.invalid`,
    status: "active",
  }));
  await mockRoute(page, "**/v1/shifts/**", (route) =>
    route.fulfill({ json: [] }),
  );
  await mockRoute(page, "**/v1/employees**", (route) => {
    const url = new URL(route.request().url());
    const pageNo = Number(url.searchParams.get("page") ?? "1");
    const size = Number(url.searchParams.get("pageSize") ?? "20");
    return route.fulfill({
      json: {
        items: people.slice((pageNo - 1) * size, pageNo * size),
        total: people.length,
        page: pageNo,
        pageSize: size,
      },
    });
  });
  await page.goto("/en/time/shifts");
  await expect(
    page.getByRole("cell", { name: "Person 120", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Generate Rotational Cycle" }).click();
  await expect(
    page.getByRole("dialog").getByText("Employees to assign (120)"),
  ).toBeVisible();
});

test("a swap decided elsewhere is removed with a notice", async ({ page }) => {
  await mockRoute(page, "**/v1/shifts/**", async (route) => {
    const request = route.request();
    if (request.method() === "PATCH")
      return route.fulfill({
        status: 409,
        contentType: "application/problem+json",
        json: { status: 409, title: "Conflict", code: "ALREADY_DECIDED" },
      });
    if (request.url().includes("/swaps"))
      return route.fulfill({
        json: [
          {
            id: "swap-1",
            requesterId: "one",
            requesterName: "Alex Example",
            targetEmployeeId: "two",
            targetEmployeeName: "Sam Example",
            requesterDate: "2026-03-02",
            targetDate: "2026-03-03",
            status: "pending",
          },
        ],
      });
    return route.fulfill({ json: [] });
  });
  await mockRoute(page, "**/v1/employees**", (route) =>
    route.fulfill({ json: { items: [], total: 0 } }),
  );
  await page.goto("/en/time/shifts");
  await page.getByRole("button", { name: /^Shift swap requests/ }).click();
  await page
    .getByRole("button", {
      name: "Approve Swap: Alex Example and Sam Example",
    })
    .click();
  await expect(page.locator("main").getByRole("alert")).toContainText(
    "already decided",
  );
  await expect(page.getByText("Alex Example")).toHaveCount(0);
});
