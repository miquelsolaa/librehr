import AxeBuilder from "@axe-core/playwright";
import { readFileSync } from "node:fs";
import { expect, test, type Download, type Page } from "@playwright/test";
import { mockRoute, type MockRoute } from "./support/mock-api";

// ADM-002: the audit log CSV export on /settings/audit. Fictional fixtures
// shaped after the contracts in packages/contracts/src; the API is mocked, so
// no credentials are involved.
const ORG_ID = "00000000-0000-4000-8000-000000000001";
const USER_ID = "00000000-0000-4000-8000-000000000004";
const TIMESTAMP = "2026-01-15T09:00:00.000Z";
const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];
const CSV_HEADER =
  "id,created_at,actor_id,action,resource_type,resource_id,metadata";
const CSV_BODY = `${CSV_HEADER}\r\n00000000-0000-4000-8000-000000000020,${TIMESTAMP},${USER_ID},employee.update,employee,00000000-0000-4000-8000-000000000002,\r\n`;

const VERIFIED_RUN = {
  runDate: "2026-01-15",
  verifiedAt: TIMESTAMP,
  status: "verified",
  linksChecked: 1234,
  problemCount: 0,
  problems: {},
};

async function expectNoAxeViolations(page: Page): Promise<void> {
  const results = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
  expect(results.violations).toEqual([]);
}

async function signIn(page: Page, role: "admin" | "employee"): Promise<void> {
  await page.addInitScript((sessionRole) => {
    localStorage.setItem(
      "librehr_auth_session",
      JSON.stringify({
        userId: "00000000-0000-4000-8000-000000000004",
        organizationId: "00000000-0000-4000-8000-000000000001",
        email: "sample@example.invalid",
        role: sessionRole,
        token: "sample-token",
      }),
    );
  }, role);
}

/**
 * Serves the identity and shell endpoints, plus the export. `exportStatus`
 * above 399 makes the export fail with a problem document.
 */
async function mockAudit(
  page: Page,
  options: {
    role: "admin" | "employee";
    exportStatus?: number;
    chainStatus?: unknown;
  },
): Promise<void> {
  const json = (route: MockRoute, body: unknown, status = 200) =>
    route.fulfill({
      status,
      contentType:
        status >= 400 ? "application/problem+json" : "application/json",
      body: JSON.stringify(body),
    });

  await mockRoute(page, "**/v1/org", (route) =>
    json(route, {
      id: ORG_ID,
      name: "Example Org",
      slug: "example-org",
      defaultLocale: "en",
      timezone: "Europe/Madrid",
      createdAt: TIMESTAMP,
      updatedAt: TIMESTAMP,
    }),
  );
  await mockRoute(page, "**/v1/me", (route) =>
    json(route, {
      user: {
        id: USER_ID,
        email: "sample@example.invalid",
        name: "Sample User",
        role: options.role,
        organizationId: ORG_ID,
        twoFactorEnabled: false,
      },
      organization: {
        id: ORG_ID,
        name: "Example Org",
        slug: "example-org",
        defaultLocale: "en",
        timezone: "Europe/Madrid",
        requireTwoFactor: false,
      },
      permissions: [],
    }),
  );
  await mockRoute(page, "**/v1/notifications", (route) =>
    json(route, { items: [], unreadCount: 0 }),
  );
  await mockRoute(page, "**/v1/edition", (route) =>
    json(route, { edition: "community", licenseStatus: "none", features: [] }),
  );
  await mockRoute(page, "**/v1/time/current-status", (route) =>
    json(route, { status: "clocked_out", lastEvent: null }),
  );
  await mockRoute(page, "**/v1/audit/chain-status", (route) =>
    json(route, options.chainStatus ?? { lastRun: VERIFIED_RUN }),
  );
  await mockRoute(page, /\/v1\/audit\/export/, (route) => {
    if (options.exportStatus && options.exportStatus >= 400) {
      return json(
        route,
        { type: "about:blank", title: "Internal error", status: 500 },
        options.exportStatus,
      );
    }
    return route.fulfill({
      status: 200,
      contentType: "text/csv; charset=utf-8",
      headers: { "Content-Disposition": 'attachment; filename="audit.csv"' },
      body: CSV_BODY,
    });
  });
}

async function openAuditSettings(page: Page): Promise<void> {
  await page.goto("/en/settings/audit");
  await expect(
    page.getByRole("heading", { level: 1, name: "Audit log", exact: true }),
  ).toBeVisible();
}

const DOWNLOAD_BUTTON = /Download audit log \(CSV\)/;
const DOWNLOAD_ERROR = "The audit log could not be downloaded. Try again.";

test.describe("ADM-002 audit log export (admin)", () => {
  test("admin downloads the CSV and the first line is the header", async ({
    page,
  }) => {
    await signIn(page, "admin");
    await mockAudit(page, { role: "admin" });
    await openAuditSettings(page);

    const downloadPromise = page.waitForEvent("download");
    await page.getByRole("button", { name: DOWNLOAD_BUTTON }).click();
    const download: Download = await downloadPromise;

    expect(download.suggestedFilename()).toMatch(
      /^audit-log-\d{4}-\d{2}-\d{2}\.csv$/,
    );
    const path = await download.path();
    expect(path).not.toBeNull();
    const [firstLine] = readFileSync(path ?? "", "utf8").split(/\r?\n/);
    expect(firstLine).toBe(CSV_HEADER);
    await expect(page.getByText(DOWNLOAD_ERROR)).toHaveCount(0);
  });

  test("a failed export shows a visible alert and starts no download", async ({
    page,
  }) => {
    const downloads: Download[] = [];
    page.on("download", (download) => downloads.push(download));
    await signIn(page, "admin");
    await mockAudit(page, { role: "admin", exportStatus: 500 });
    await openAuditSettings(page);

    await page.getByRole("button", { name: DOWNLOAD_BUTTON }).click();

    await expect(
      page.getByRole("alert").filter({ hasText: DOWNLOAD_ERROR }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: DOWNLOAD_BUTTON }),
    ).toBeEnabled();
    expect(downloads).toEqual([]);
  });

  test("the audit log page passes axe", async ({ page }) => {
    await signIn(page, "admin");
    await mockAudit(page, { role: "admin" });
    await openAuditSettings(page);
    await expect(
      page.getByRole("button", { name: DOWNLOAD_BUTTON }),
    ).toBeVisible();
    await expectNoAxeViolations(page);
  });
});

test.describe("ADM-002 audit log filters", () => {
  test("the export carries the filled resource filters and leaves out blank ones", async ({
    page,
  }) => {
    await signIn(page, "admin");
    await mockAudit(page, { role: "admin" });
    await openAuditSettings(page);

    await page.getByLabel("Resource type (optional)").fill(" employee ");
    const requestPromise = page.waitForRequest(/\/v1\/audit\/export/);
    await page.getByRole("button", { name: DOWNLOAD_BUTTON }).click();
    const request = await requestPromise;

    const params = new URL(request.url()).searchParams;
    expect(params.get("resourceType")).toBe("employee");
    expect(params.has("resourceId")).toBe(false);
    // The export covers the whole filtered range: no page size is sent.
    expect(params.has("limit")).toBe(false);
  });

  test("the export carries the chosen date range", async ({ page }) => {
    await signIn(page, "admin");
    await mockAudit(page, { role: "admin" });
    await openAuditSettings(page);

    await page.getByLabel("From (optional)").fill("2026-01-01");
    await page.getByLabel("To (optional)").fill("2026-01-31");
    const requestPromise = page.waitForRequest(/\/v1\/audit\/export/);
    await page.getByRole("button", { name: DOWNLOAD_BUTTON }).click();

    const params = new URL((await requestPromise).url()).searchParams;
    expect(params.get("from")).toBe("2026-01-01");
    expect(params.get("to")).toBe("2026-01-31");
  });

  test("an end date before the start date blocks the export", async ({
    page,
  }) => {
    await signIn(page, "admin");
    await mockAudit(page, { role: "admin" });
    await openAuditSettings(page);

    await page.getByLabel("From (optional)").fill("2026-02-01");
    await page.getByLabel("To (optional)").fill("2026-01-31");

    await expect(
      page.getByText("The end date must be on or after the start date."),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: DOWNLOAD_BUTTON }),
    ).toBeDisabled();
  });

  test("the list loads older entries with the last row's cursor", async ({
    page,
  }) => {
    const entry = (n: number) => ({
      id: `00000000-0000-4000-8000-${String(1000 + n).padStart(12, "0")}`,
      organizationId: ORG_ID,
      actorId: USER_ID,
      action: `fixture.event.${n}`,
      resourceType: "employee",
      resourceId: null,
      metadata: null,
      createdAt: TIMESTAMP,
      cursor: `cursor-${n}`,
    });
    const cursors: (string | null)[] = [];
    await signIn(page, "admin");
    await mockAudit(page, { role: "admin" });
    await mockRoute(page, /\/v1\/audit\?/, (route) => {
      const cursor = new URL(route.request().url()).searchParams.get("cursor");
      cursors.push(cursor);
      const rows = cursor
        ? [entry(50)]
        : Array.from({ length: 50 }, (_, n) => entry(n));
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(rows),
      });
    });
    await openAuditSettings(page);

    await page.getByRole("button", { name: "Show entries" }).click();
    await expect(page.getByText("50 entries shown")).toBeVisible();
    await page.getByRole("button", { name: "Load older entries" }).click();
    await expect(page.getByText("51 entries shown")).toBeVisible();
    await expect(page.getByText("fixture.event.50")).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Load older entries" }),
    ).toHaveCount(0);
    expect(cursors).toEqual([null, "cursor-49"]);
    await expectNoAxeViolations(page);
  });

  test("the filter fields pass axe", async ({ page }) => {
    await signIn(page, "admin");
    await mockAudit(page, { role: "admin" });
    await openAuditSettings(page);
    await expect(page.getByLabel("Resource ID (optional)")).toBeVisible();
    await expectNoAxeViolations(page);
  });
});

test.describe("ADM-002 audit log export (non-admin)", () => {
  test("an employee sees no download control", async ({ page }) => {
    await signIn(page, "employee");
    await mockAudit(page, { role: "employee" });
    await openAuditSettings(page);

    await expect(
      page.getByText(
        "Only administrators and auditors can download the audit log.",
      ),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: DOWNLOAD_BUTTON }),
    ).toHaveCount(0);
  });
});

const STALE_WARNING = /more than 48 hours ago/;

test.describe("ADM-002 audit log integrity check", () => {
  test("shows the newest verified run", async ({ page }) => {
    await page.clock.setFixedTime(new Date("2026-01-15T12:00:00.000Z"));
    await signIn(page, "admin");
    await mockAudit(page, { role: "admin" });
    await openAuditSettings(page);
    await expect(
      page.getByRole("status").filter({ hasText: "1,234 entries checked" }),
    ).toContainText("Jan 15, 2026");
    await expect(page.getByText(STALE_WARNING)).toHaveCount(0);
  });

  test("warns when the newest run is older than 48 hours", async ({ page }) => {
    // The daily job stopped: the old result is shown, flagged as stale.
    await page.clock.setFixedTime(new Date("2026-01-17T09:00:01.000Z"));
    await signIn(page, "admin");
    await mockAudit(page, { role: "admin" });
    await openAuditSettings(page);
    await expect(
      page.getByRole("status").filter({ hasText: "1,234 entries checked" }),
    ).toBeVisible();
    await expect(page.getByText(STALE_WARNING)).toContainText("Jan 15, 2026");
    await expectNoAxeViolations(page);
  });

  test("alerts when the chain did not verify", async ({ page }) => {
    await signIn(page, "admin");
    await mockAudit(page, {
      role: "admin",
      chainStatus: {
        lastRun: {
          ...VERIFIED_RUN,
          status: "tampered",
          problemCount: 2,
          problems: { row_mismatch: 2 },
        },
      },
    });
    await openAuditSettings(page);
    await expect(
      page.getByRole("alert").filter({ hasText: "2 problems found" }),
    ).toBeVisible();
    await expectNoAxeViolations(page);
  });

  test("says when no check has run yet", async ({ page }) => {
    await signIn(page, "admin");
    await mockAudit(page, { role: "admin", chainStatus: { lastRun: null } });
    await openAuditSettings(page);
    await expect(
      page.getByText("has not been checked yet", { exact: false }),
    ).toBeVisible();
  });
});
