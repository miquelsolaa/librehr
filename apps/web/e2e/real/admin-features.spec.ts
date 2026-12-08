import { readFileSync } from "node:fs";
import { expect, test, type Download, type Page } from "@playwright/test";
import { apiGet, expectNoAxeViolations, signIn } from "../support/real-api";
import {
  ADMIN_EMAIL,
  ADMIN_PASSWORD,
  API_URL,
  EMPLOYEE_EMAIL,
  EMPLOYEE_PASSWORD,
} from "./real-env";

/**
 * ADM-002 and ADM-003 against the real API and Postgres. Runs after the core
 * journey, so the audit rows it wrote are part of the export. Nothing is
 * mocked. The tests run in order: the rename is what the export must record.
 */
test.describe.configure({ mode: "serial" });

const RENAMED = "Example Renamed Org";
const CSV_HEADER =
  "id,created_at,actor_id,action,resource_type,resource_id,metadata";
const DOWNLOAD_BUTTON = /Download audit log \(CSV\)/;

async function signInAs(
  page: Page,
  email: string,
  password: string,
): Promise<void> {
  await signIn(page, email, password);
  await expect(page).toHaveURL(/\/en\/home/);
}

/** Downloads the audit CSV from the settings page, optionally filtered. */
async function downloadAuditCsv(
  page: Page,
  resourceType?: string,
): Promise<string> {
  await page.goto("/en/settings/audit");
  await expect(
    page.getByRole("heading", { level: 1, name: "Audit log", exact: true }),
  ).toBeVisible();
  if (resourceType) {
    await page.getByLabel("Resource type (optional)").fill(resourceType);
  }
  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: DOWNLOAD_BUTTON }).click();
  const download: Download = await downloadPromise;
  const path = await download.path();
  if (!path) throw new Error("The audit log download has no file");
  return readFileSync(path, "utf8");
}

/** Data rows of the CSV, split into columns. No field before metadata has a comma. */
function dataRows(csv: string): string[][] {
  return csv
    .split(/\r?\n/)
    .filter((line) => line.length > 0)
    .slice(1)
    .map((line) => line.split(","));
}

test("admin renames the organization and the new name survives a reload (ADM-003)", async ({
  page,
}) => {
  await signInAs(page, ADMIN_EMAIL, ADMIN_PASSWORD);
  await page.goto("/en/settings");
  await page.getByRole("textbox", { name: "Display name" }).fill(RENAMED);
  await page.getByRole("button", { name: "Save name" }).click();
  await expect(
    page.getByRole("status").filter({ hasText: "Name saved." }),
  ).toBeVisible();

  await page.reload();
  await expect(page.getByRole("textbox", { name: "Display name" })).toHaveValue(
    RENAMED,
  );
  const org = await apiGet<{ name: string }>(page.request, "/org");
  expect(org.name).toBe(RENAMED);
});

test("the admin downloads the audit log, and it records the journey and the rename (ADM-002)", async ({
  page,
}) => {
  await signInAs(page, ADMIN_EMAIL, ADMIN_PASSWORD);
  const csv = await downloadAuditCsv(page);

  expect(csv.split(/\r?\n/)[0]).toBe(CSV_HEADER);
  const actions = dataRows(csv).map((columns) => columns[3]);
  expect(actions).toContain("org.update");
  expect(actions).toContain("invitation.create");
  expect(actions).toContain("leave.request.create");
});

test("the resource filter narrows the downloaded log to that resource type (ADM-002)", async ({
  page,
}) => {
  await signInAs(page, ADMIN_EMAIL, ADMIN_PASSWORD);
  const csv = await downloadAuditCsv(page, "organization");

  const rows = dataRows(csv);
  expect(rows.length).toBeGreaterThan(0);
  for (const columns of rows) expect(columns[4]).toBe("organization");
});

test("an employee is refused the export by the API and the page (ADM-002)", async ({
  page,
}) => {
  await signInAs(page, EMPLOYEE_EMAIL, EMPLOYEE_PASSWORD);
  const response = await page.request.get(`${API_URL}/v1/audit/export`);
  expect(response.status()).toBe(403);

  await page.goto("/en/settings/audit");
  await expect(
    page.getByText(
      "Only administrators and auditors can download the audit log.",
    ),
  ).toBeVisible();
});

test("the audit log page with its filter fields passes axe (ADM-002)", async ({
  page,
}) => {
  await signInAs(page, ADMIN_EMAIL, ADMIN_PASSWORD);
  await page.goto("/en/settings/audit");
  await expect(page.getByLabel("Resource ID (optional)")).toBeVisible();
  await expectNoAxeViolations(page);
});
