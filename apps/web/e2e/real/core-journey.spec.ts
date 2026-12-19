import { expect, test, type Page } from "@playwright/test";
import { waitForMessageTo } from "../support/mailpit";
import { seedProfile } from "../support/mock-api";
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
  WEB_URL,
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

// A Tuesday and Wednesday about five weeks ahead, moved a week on while
// either is a fixed Spanish national holiday: a new location has no holiday
// calendar, so the statutory fallback applies and the request must be two
// working days.
const FIXED_NATIONAL_HOLIDAYS = new Set([
  "01-01",
  "01-06",
  "05-01",
  "08-15",
  "10-12",
  "11-01",
  "12-06",
  "12-08",
  "12-25",
]);
const today = new Date();
let leaveOffset = ((2 - today.getUTCDay() + 7) % 7) + 35;
while (
  [0, 1].some((extra) =>
    FIXED_NATIONAL_HOLIDAYS.has(isoDay(today, leaveOffset + extra).slice(5)),
  )
) {
  leaveOffset += 7;
}
const LEAVE_START = isoDay(today, leaveOffset);
const LEAVE_END = isoDay(today, leaveOffset + 1);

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
  await expect(reopened.getByText("saved on this device")).toBeVisible();
  await reopened.reload();
  await expect(
    reopened.getByRole("button", { name: "Clock Out" }),
  ).toBeVisible();

  // The session expired while offline: back online, the replay is refused
  // and the shell's 401 opens sign-in with a way back to the time page. The
  // punch stays on the device and is sent once the same person signs in.
  await context.clearCookies({ name: "librehr_session" });
  await context.setOffline(false);
  await expect(reopened).toHaveURL(/\/en\/sign-in(\?|$)/);
  await reopened.getByLabel("Email address").fill(EMPLOYEE_EMAIL);
  await reopened.getByLabel("Password").fill(EMPLOYEE_PASSWORD);
  await reopened.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(reopened).toHaveURL(/\/en\/(time|home)$/);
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

test("the server renders the directory for an authorized session (EMP-001)", async ({
  browser,
  page,
}) => {
  await signInAs(page, ADMIN_EMAIL, ADMIN_PASSWORD);
  const apiResponse = await page.request.get(`${API_URL}/v1/employees`);
  expect(apiResponse.ok()).toBe(true);
  expect(apiResponse.headers()["cache-control"]).toContain("no-store");
  const context = await browser.newContext({
    baseURL: page.url(),
    javaScriptEnabled: false,
    storageState: await page.context().storageState(),
    viewport: { width: 360, height: 640 },
  });
  try {
    const directory = await context.newPage();
    const response = await directory.goto("/en/people");
    expect(response?.headers()["cache-control"]).toMatch(
      /private.*no-store|no-store.*private/,
    );
    await expect(
      directory.getByText(EMPLOYEE_NAME, { exact: true }),
    ).toBeVisible();
  } finally {
    await context.close();
  }

  const browserQueries: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname === "/v1/employees") {
      browserQueries.push(url.searchParams.get("search") ?? "");
    }
  });
  await page.goto("/en/people");
  await expect(page.getByText(EMPLOYEE_NAME, { exact: true })).toBeVisible();
  const search = page.getByRole("textbox", { name: /search/i });
  await search.fill("Nonexistent");
  await expect(page.getByText("No employees found")).toBeVisible();
  expect(browserQueries).toEqual(["Nonexistent"]);

  await seedProfile(page, { name: "Other Account", role: "admin" });
  await page.reload();
  await expect(
    page.getByRole("button", { name: "Account menu" }),
  ).toBeVisible();
  await expect(page.getByText("Sign in to view people.")).toBeVisible();
  await expect(page.getByText(EMPLOYEE_NAME, { exact: true })).toHaveCount(0);
  expect(browserQueries).toEqual(["Nonexistent"]);
});

test("the server renders the sign-in prompt and omits directory rows without a session (EMP-001)", async ({
  browser,
}) => {
  const page = await browser.newPage({
    baseURL: WEB_URL,
    javaScriptEnabled: false,
  });
  try {
    const response = await page.goto("/en/people");
    expect(response?.headers()["cache-control"]).toMatch(
      /private.*no-store|no-store.*private/,
    );
    await expect(page.getByText("Sign in to view people.")).toBeVisible();
    await expect(page.getByText(EMPLOYEE_NAME, { exact: true })).toHaveCount(0);
  } finally {
    await page.close();
  }
});

test("the server respects the API's directory denial for an auditor (EMP-001)", async ({
  browser,
  page,
}) => {
  await signInAs(page, ADMIN_EMAIL, ADMIN_PASSWORD);
  const { latestAccessUntil } = await apiGet<{ latestAccessUntil: string }>(
    page.request,
    "/auditors",
  );
  const email = EMPLOYEE_EMAIL.replace(/^employee-/, "auditor-");
  await apiPost(page.request, "/invitations", {
    email,
    role: "auditor",
    accessUntil: latestAccessUntil,
  });
  const mail = await waitForMessageTo(page.request, MAILPIT_URL, email);
  const token = /\/invite\/([^\s/?#]+)/.exec(mail.text)?.[1];
  expect(token, "an invitation link in the email").toBeTruthy();

  const auditor = await browser.newPage({
    baseURL: page.url(),
    javaScriptEnabled: false,
  });
  try {
    await apiPost(
      auditor.request,
      "/invitations/accept",
      { token, name: "Sample Auditor", password: EMPLOYEE_PASSWORD },
      200,
    );
    expect(
      (await auditor.request.get(`${API_URL}/v1/employees`)).status(),
    ).toBe(403);
    const response = await auditor.goto("/en/people");
    expect(response?.headers()["cache-control"]).toMatch(
      /private.*no-store|no-store.*private/,
    );
    await expect(
      auditor.getByText("People information could not be loaded."),
    ).toBeVisible();
    await expect(auditor.getByText(EMPLOYEE_NAME, { exact: true })).toHaveCount(
      0,
    );
  } finally {
    await auditor.close();
  }
});
