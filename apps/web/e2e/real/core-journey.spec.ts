import { expect, test, type Page } from "@playwright/test";
import { waitForMessageTo } from "../support/mailpit";
import {
  apiGet,
  apiPost,
  apiPut,
  ensureInstanceSetUp,
  expectNoAxeViolations,
  problemCode,
  signIn,
} from "../support/real-api";
import {
  ADMIN_EMAIL,
  ADMIN_PASSWORD,
  API_URL,
  EMPLOYEE_EMAIL,
  EMPLOYEE_NAME,
  EMPLOYEE_PASSWORD,
  MAILPIT_URL,
} from "./real-env";

/**
 * The core journey against the real API and Postgres: an invited employee
 * clocks in and out (TIM-001) and requests leave, and the admin approves it
 * (LEA-004). Preconditions go through the API as the admin (decision D3);
 * every journey step goes through the UI. The tests run in order and share
 * one organization.
 */
test.describe.configure({ mode: "serial" });

interface Department {
  id: string;
}
interface LeaveRequest {
  id: string;
  status: string;
  workingDays: number;
  decisionReason: string | null;
}
interface ClockStatus {
  status: string;
  lastEvent: {
    eventType: string;
    source: string;
    prevHash: string | null;
  } | null;
}

const LEAVE_TYPE_NAME = "Vacation";

/** YYYY-MM-DD of `date` shifted by `days`, in UTC. */
function isoDay(date: Date, days: number): string {
  const shifted = new Date(date);
  shifted.setUTCDate(shifted.getUTCDate() + days);
  return shifted.toISOString().slice(0, 10);
}

// A Tuesday and Wednesday about five weeks ahead: two working days, since a
// new location has no holidays configured.
const today = new Date();
const daysToTuesday = (2 - today.getUTCDay() + 7) % 7;
const LEAVE_START = isoDay(today, daysToTuesday + 35);
const LEAVE_END = isoDay(today, daysToTuesday + 36);

async function signInAs(
  page: Page,
  email: string,
  password: string,
): Promise<void> {
  await signIn(page, email, password);
  await expect(page).toHaveURL(/\/en\/home/);
}

test.beforeAll(async ({ browser }) => {
  // The admin's session cookie also authorizes its request context.
  const context = await browser.newContext();
  await ensureInstanceSetUp(context.request);
  await signInAs(await context.newPage(), ADMIN_EMAIL, ADMIN_PASSWORD);
  const { request } = context;

  const [department] = await apiGet<Department[]>(request, "/org/departments");
  if (!department) throw new Error("The setup wizard created no department");
  // LEA-007: leave cannot be requested until the department has a policy.
  await apiPut(request, `/org/departments/${department.id}/coverage`, {
    minPresencePercent: 0,
  });
  await apiPost(request, "/leave/types", {
    name: LEAVE_TYPE_NAME,
    code: "vacation",
  });
  await apiPost(request, "/invitations", {
    email: EMPLOYEE_EMAIL,
    role: "employee",
    departmentId: department.id,
  });
  await context.close();
});

test("the employee accepts the emailed invitation", async ({ page }) => {
  const mail = await waitForMessageTo(
    page.request,
    MAILPIT_URL,
    EMPLOYEE_EMAIL,
  );
  // The link uses the organization's locale; the token is what matters.
  const token = /\/invite\/([^\s/?#]+)/.exec(mail.text)?.[1];
  expect(token, "an invitation link in the email").toBeTruthy();

  await page.goto(`/en/invite/${token}`);
  await page.getByLabel("Your full name").fill(EMPLOYEE_NAME);
  await page.getByLabel("Create a password").fill(EMPLOYEE_PASSWORD);
  await page.getByRole("button", { name: "Accept Invitation & Join" }).click();
  await expect(page).toHaveURL(/\/en\/home/);
});

test("the employee clocks in and out from the home widget (TIM-001)", async ({
  page,
}) => {
  await signInAs(page, EMPLOYEE_EMAIL, EMPLOYEE_PASSWORD);
  const main = page.getByRole("main");
  await main.getByRole("button", { name: "Clock In" }).click();
  await main.getByRole("button", { name: "Clock Out" }).click();
  await expect(main.getByRole("button", { name: "Clock In" })).toBeVisible();

  // Both punches are stored: the clock-out is the newest event, chained to
  // the clock-in before it (TIM-001 tamper evidence).
  const status = await apiGet<ClockStatus>(
    page.request,
    "/time/current-status",
  );
  expect(status.status).toBe("clocked_out");
  expect(status.lastEvent?.eventType).toBe("clock_out");
  expect(status.lastEvent?.source).toBe("web");
  expect(status.lastEvent?.prevHash).toBeTruthy();
});

test("the installed app opens an offline clock in a fresh tab and replays to the real API (TIM-001)", async ({
  page,
  context,
}) => {
  await signInAs(page, EMPLOYEE_EMAIL, EMPLOYEE_PASSWORD);
  await expect(
    page.getByRole("main").getByRole("button", { name: "Clock In" }),
  ).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(() => Boolean(navigator.serviceWorker.controller)),
    )
    .toBe(true);
  await page.close();

  await context.setOffline(true);
  const reopened = await context.newPage();
  await reopened.goto("/en/home");
  await expect(
    reopened.getByRole("heading", { name: "Offline clock" }),
  ).toBeVisible();
  await reopened.getByRole("button", { name: "Clock In" }).click();
  await expect(reopened.getByRole("status")).toContainText(
    "saved on this device",
  );
  await reopened.reload();
  await expect(
    reopened.getByRole("button", { name: "Clock Out" }),
  ).toBeVisible();

  await context.clearCookies({ name: "librehr_session" });
  await context.setOffline(false);
  await expect(reopened).toHaveURL(/\/en\/time$/);
  await expect(
    reopened
      .getByRole("main")
      .getByRole("alert")
      .filter({ hasText: "could not be sent" }),
  ).toBeVisible();

  await signInAs(reopened, EMPLOYEE_EMAIL, EMPLOYEE_PASSWORD);
  await expect
    .poll(() => apiGet<ClockStatus>(reopened.request, "/time/current-status"))
    .toMatchObject({
      status: "clocked_in",
      lastEvent: { eventType: "clock_in", source: "web" },
    });
  await reopened
    .getByRole("main")
    .getByRole("button", { name: "Clock Out" })
    .click();
  await expect(
    reopened.getByRole("main").getByRole("button", { name: "Clock In" }),
  ).toBeVisible();
});

test("the employee requests leave and cannot approve it (LEA-004)", async ({
  page,
}) => {
  await signInAs(page, EMPLOYEE_EMAIL, EMPLOYEE_PASSWORD);
  await page.goto("/en/time-off/request");
  await expect(
    page.getByRole("option", { name: new RegExp(LEAVE_TYPE_NAME) }),
  ).toHaveCount(1);
  await expectNoAxeViolations(page);
  await page.getByLabel("Start Date").fill(LEAVE_START);
  await page.getByLabel("End Date").fill(LEAVE_END);
  await page.getByLabel("Notes (optional)").fill("Family visit");
  await page.getByRole("button", { name: "Submit Request" }).click();

  await expect(page).toHaveURL(/\/en\/time-off$/);
  const requests = page.getByRole("region", { name: "My Leave Requests" });
  await expect(requests.getByText(LEAVE_TYPE_NAME)).toBeVisible();
  // The API computed the working days of the period.
  await expect(requests.getByText(/· 2 days/)).toBeVisible();
  await expect(requests.getByText("Pending")).toBeVisible();

  // Nobody decides their own request: the API refuses, whatever the UI shows.
  const [request] = await apiGet<LeaveRequest[]>(
    page.request,
    "/leave/requests",
  );
  if (!request) throw new Error("The leave request was not stored");
  const res = await page.request.post(
    `${API_URL}/v1/leave/requests/${request.id}/decide`,
    { data: { decision: "approve", reason: "Approving my own request" } },
  );
  expect(res.status()).toBe(403);
  expect(await problemCode(res)).toBe("SELF_APPROVAL_FORBIDDEN");
});

test("the admin approves the request with a comment (LEA-004)", async ({
  page,
}) => {
  await signInAs(page, ADMIN_EMAIL, ADMIN_PASSWORD);
  await page.goto("/en/approvals");
  const approve = page.getByRole("button", {
    name: new RegExp(`^Approve: ${EMPLOYEE_NAME}`),
  });
  await expect(approve).toBeVisible();
  await expectNoAxeViolations(page);

  await approve.click();
  const dialog = page.getByRole("dialog");
  await dialog
    .getByLabel("Comment for the employee (optional)")
    .fill("Enjoy the time off");
  await dialog.getByRole("button", { name: "Approve" }).click();
  await expect(
    page
      .getByRole("status")
      .filter({ hasText: `Approved ${EMPLOYEE_NAME}'s request.` }),
  ).toHaveCount(1);
  await expect(approve).toHaveCount(0);
});

test("the employee sees the request approved and the days taken", async ({
  page,
}) => {
  await signInAs(page, EMPLOYEE_EMAIL, EMPLOYEE_PASSWORD);
  await page.goto("/en/time-off");
  const requests = page.getByRole("region", { name: "My Leave Requests" });
  await expect(requests.getByText("Approved")).toBeVisible();

  // Approval books the usage in the leave ledger (LEA-005).
  const balance = page.getByRole("region", { name: "Remaining Balance" });
  await expect(balance.getByText(LEAVE_TYPE_NAME)).toBeVisible();
  await expect(balance.getByText("days taken")).toBeVisible();
  const ledger = await apiGet<{ totalUsed: number }>(
    page.request,
    "/leave/balance",
  );
  expect(ledger.totalUsed).toBe(2);
  const [request] = await apiGet<LeaveRequest[]>(
    page.request,
    "/leave/requests",
  );
  expect(request).toMatchObject({
    status: "approved",
    workingDays: 2,
    decisionReason: "Enjoy the time off",
  });
});
