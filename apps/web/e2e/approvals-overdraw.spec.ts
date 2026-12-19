import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { mockRoute, seedProfile } from "./support/mock-api";

// LEA-004 ("flag per policy"): an approval that would overdraw a balance
// that may not go negative shows the shortfall and asks to confirm.

const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];

const leave = {
  id: "00000000-0000-4000-8000-0000000000a1",
  employeeId: "00000000-0000-4000-8000-0000000000b1",
  employeeName: "Alex Example",
  leaveTypeId: "00000000-0000-4000-8000-0000000000c1",
  leaveTypeName: "Vacation",
  leaveTypeCode: "VAC",
  leaveTypeColor: "#2f6f4e",
  startDate: "2026-12-14",
  endDate: "2026-12-18",
  halfDayStart: false,
  halfDayEnd: false,
  workingDays: 5,
  status: "pending",
  notes: "Family trip",
  selfApproval: false,
  createdAt: "2026-11-01T09:00:00.000Z",
};

const overdrawn = {
  type: "about:blank",
  title: "Conflict",
  status: 409,
  code: "INSUFFICIENT_BALANCE",
  shortfallDays: 3,
};

/** Refuses approvals without the acknowledgement; records every body. */
async function mockInbox(page: Page): Promise<Record<string, unknown>[]> {
  const bodies: Record<string, unknown>[] = [];
  let pending = [leave];
  await mockRoute(page, "**/v1/approvals/pending", (route) =>
    route.fulfill({
      json: { leaveRequests: pending, timeCorrections: [], truncated: false },
    }),
  );
  await mockRoute(page, "**/decide", async (route) => {
    const body = route.request().postDataJSON() as Record<string, unknown>;
    bodies.push(body);
    if (body["acknowledgeInsufficientBalance"] !== true) {
      return route.fulfill({
        status: 409,
        contentType: "application/problem+json",
        json: overdrawn,
      });
    }
    pending = [];
    return route.fulfill({ json: { ...leave, status: "approved" } });
  });
  return bodies;
}

test.describe("approving past the balance", () => {
  test.beforeEach(async ({ page }) => {
    await seedProfile(page, { role: "manager", name: "Morgan Manager" });
  });

  test("shows the shortfall and approves once confirmed", async ({ page }) => {
    const bodies = await mockInbox(page);
    await page.goto("/en/approvals");

    await page.getByRole("button", { name: /^Approve: Alex Example/ }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel(/comment/i).fill("Agreed with HR");
    await dialog.getByRole("button", { name: "Approve" }).click();

    await expect(dialog.getByRole("alert")).toContainText(
      "leaves the employee's balance 3 days short",
    );
    const axe = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
    expect(axe.violations).toEqual([]);

    await dialog.getByRole("button", { name: "Approve anyway" }).click();
    await expect(page.getByText("Family trip")).toHaveCount(0);
    await expect(page.getByRole("status")).toHaveText(
      "Approved Alex Example's request.",
    );
    expect(bodies).toEqual([
      { decision: "approve", reason: "Agreed with HR" },
      {
        decision: "approve",
        reason: "Agreed with HR",
        acknowledgeInsufficientBalance: true,
      },
    ]);
  });

  test("cancelling the confirmation leaves the request pending", async ({
    page,
  }) => {
    const bodies = await mockInbox(page);
    await page.goto("/en/approvals");

    await page.getByRole("button", { name: /^Approve: Alex Example/ }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("button", { name: "Approve" }).click();
    await expect(dialog.getByRole("alert")).toBeVisible();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(page.getByText("Family trip")).toBeVisible();

    // Asking again starts over: no acknowledgement is carried over.
    await page.getByRole("button", { name: /^Approve: Alex Example/ }).click();
    await expect(dialog.getByRole("alert")).toHaveCount(0);
    await dialog.getByRole("button", { name: "Approve" }).click();
    await expect(dialog.getByRole("alert")).toBeVisible();
    expect(bodies).toEqual([{ decision: "approve" }, { decision: "approve" }]);
  });
});
