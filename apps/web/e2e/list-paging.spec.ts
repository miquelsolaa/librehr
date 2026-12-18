import { expect, test, type Page } from "@playwright/test";
import { mockRoute, seedProfile } from "./support/mock-api";

// The document and correction lists come one page (100 rows) at a time; the
// pages offer the older rows on request.
const PAGE = 100;
const guid = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const doc = (n: number) => ({
  id: guid(n),
  employeeId: guid(9999),
  employeeName: "Employee",
  title: `Payslip ${n}`,
  category: "payslips",
  audienceType: "individual",
  createdById: guid(9999),
  latestVersionNumber: 1,
  latestFilename: `payslip-${n}.pdf`,
  latestMimeType: "application/pdf",
  latestSizeBytes: 1024,
  createdAt: "2026-03-01T10:00:00Z",
  updatedAt: "2026-03-01T10:00:00Z",
});
const correction = (n: number) => ({
  id: guid(n),
  employeeId: guid(9999),
  employeeName: "Employee",
  refEventId: null,
  proposedEventType: "clock_in",
  proposedOccurredAt: "2026-03-02T08:00:00.000Z",
  reason: `Forgot ${n}`,
  status: "pending",
  createdAt: "2026-03-02T09:00:00.000Z",
  updatedAt: "2026-03-02T09:00:00.000Z",
});
const range = (from: number, count: number) =>
  Array.from({ length: count }, (_, i) => from + i);

async function mockDocuments(page: Page, secondPage: "ok" | "fail") {
  const asked: string[] = [];
  await mockRoute(page, "**/v1/documents**", (route) => {
    const url = new URL(route.request().url());
    if (url.pathname !== "/v1/documents") return route.fulfill({ json: [] });
    asked.push(url.search);
    const pageNo = url.searchParams.get("page");
    if (pageNo === "2" && secondPage === "fail")
      return route.fulfill({ status: 503, json: {} });
    return route.fulfill({
      json:
        pageNo === "2" ? range(PAGE + 1, 5).map(doc) : range(1, PAGE).map(doc),
    });
  });
  return asked;
}

test("documents: older documents load after the first page", async ({
  page,
}) => {
  await seedProfile(page, { role: "admin" });
  const asked = await mockDocuments(page, "ok");
  await page.goto("/en/documents");
  await expect(page.getByText("Payslip 100", { exact: true })).toBeVisible();
  expect(asked[0]).toContain("pageSize=100");
  await page.getByRole("button", { name: "Load older documents" }).click();
  await expect(page.getByText("Payslip 105", { exact: true })).toBeVisible();
  await expect(page.locator("tbody tr")).toHaveCount(105);
  // A short page is the last one.
  await expect(
    page.getByRole("button", { name: "Load older documents" }),
  ).toHaveCount(0);
});

test("documents: a failed next page keeps the loaded rows and says so", async ({
  page,
}) => {
  await seedProfile(page, { role: "admin" });
  await mockDocuments(page, "fail");
  await page.goto("/en/documents");
  await page.getByRole("button", { name: "Load older documents" }).click();
  await expect(
    page
      .getByRole("alert")
      .filter({ hasText: "Could not load more documents" }),
  ).toBeVisible();
  await expect(page.locator("tbody tr")).toHaveCount(PAGE);
});

async function mockCorrections(page: Page, secondPage: "ok" | "fail") {
  await mockRoute(page, "**/v1/time/corrections**", (route) => {
    const pageNo = new URL(route.request().url()).searchParams.get("page");
    if (pageNo === "2" && secondPage === "fail")
      return route.fulfill({ status: 503, json: {} });
    return route.fulfill({
      json:
        pageNo === "2"
          ? range(PAGE + 1, 2).map(correction)
          : range(1, PAGE).map(correction),
    });
  });
}

test("corrections: older corrections load after the first page", async ({
  page,
}) => {
  await seedProfile(page);
  await mockCorrections(page, "ok");
  await page.goto("/en/time/corrections");
  await expect(page.getByText("Forgot 100", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Load older corrections" }).click();
  await expect(page.getByText("Forgot 102", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Load older corrections" }),
  ).toHaveCount(0);
});

test("corrections: a failed next page offers a retry", async ({ page }) => {
  await seedProfile(page);
  await mockCorrections(page, "fail");
  await page.goto("/en/time/corrections");
  await page.getByRole("button", { name: "Load older corrections" }).click();
  await expect(
    page
      .getByRole("alert")
      .filter({ hasText: "Could not load older corrections" }),
  ).toBeVisible();
  await expect(
    page.getByRole("main").getByRole("button", { name: "Try again" }),
  ).toBeVisible();
  await expect(page.getByText("Forgot 1", { exact: true })).toBeVisible();
});
