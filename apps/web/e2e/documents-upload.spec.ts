import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { mockRoute, seedProfile } from "./support/mock-api";

// DOC-004 / DOC-005: upload failures get specific messages, and files the API
// would refuse are stopped in the browser before any request is sent.

const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];
const TIMESTAMP = "2026-01-15T09:00:00.000Z";
const PDF_BYTES = Buffer.from("%PDF-1.7\n%sample\n");

interface UploadMock {
  uploads: unknown[];
  bulkBodies: { files: { filename: string }[]; dryRun: boolean }[];
}

async function mockDocumentsApi(
  page: Page,
  onUpload: (body: Record<string, unknown>) => {
    status: number;
    json: unknown;
  },
): Promise<UploadMock> {
  const state: UploadMock = { uploads: [], bulkBodies: [] };
  const stored: unknown[] = [];
  await mockRoute(page, "**/v1/documents**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (request.method() === "POST" && path === "/v1/documents") {
      const body = request.postDataJSON() as Record<string, unknown>;
      state.uploads.push(body);
      const reply = onUpload(body);
      if (reply.status < 300) stored.push(reply.json);
      return route.fulfill({
        status: reply.status,
        contentType:
          reply.status < 300 ? "application/json" : "application/problem+json",
        body: JSON.stringify(reply.json),
      });
    }
    if (request.method() === "POST" && path.endsWith("/payslips/bulk")) {
      const body = request.postDataJSON() as UploadMock["bulkBodies"][number];
      state.bulkBodies.push(body);
      return route.fulfill({
        json: {
          totalFiles: body.files.length,
          matchedCount: 0,
          unmatchedCount: body.files.length,
          matches: body.files.map((f) => ({
            filename: f.filename,
            matchedEmployeeId: null,
            status: "unmatched",
          })),
        },
      });
    }
    return route.fulfill({ json: path === "/v1/documents" ? stored : [] });
  });
  return state;
}

function documentItem(title: string, filename: string) {
  return {
    id: "00000000-0000-4000-8000-000000000010",
    employeeId: null,
    title,
    category: "contracts",
    audienceType: "individual",
    createdById: "00000000-0000-4000-8000-000000000004",
    latestVersionNumber: 1,
    latestFilename: filename,
    latestMimeType: "application/pdf",
    latestSizeBytes: PDF_BYTES.length,
    createdAt: TIMESTAMP,
    updatedAt: TIMESTAMP,
  };
}

async function openUploadForm(page: Page, title: string): Promise<void> {
  await page.goto("/en/documents");
  await page.getByRole("button", { name: "Upload Document" }).click();
  await page.getByLabel("Document Title").fill(title);
}

async function submitUpload(page: Page): Promise<void> {
  // The tab button in the header has the same name; the submit is in the form.
  await page
    .locator("form")
    .getByRole("button", { name: "Upload Document" })
    .click();
}

test.beforeEach(async ({ page }) => {
  await seedProfile(page, { role: "admin" });
});

test("uploads a PDF and lists it; the upload form passes axe", async ({
  page,
}) => {
  const api = await mockDocumentsApi(page, (body) => ({
    status: 201,
    json: documentItem(String(body["title"]), String(body["filename"])),
  }));
  await openUploadForm(page, "Signed contract");

  const results = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
  expect(results.violations).toEqual([]);

  await page.getByLabel("Select File").setInputFiles({
    name: "contract.pdf",
    mimeType: "application/pdf",
    buffer: PDF_BYTES,
  });
  await submitUpload(page);

  await expect(page.getByText("Document uploaded successfully")).toBeVisible();
  await expect(page.getByText("Signed contract")).toBeVisible();
  expect(api.uploads).toHaveLength(1);
  expect(api.uploads[0]).toMatchObject({
    filename: "contract.pdf",
    mimeType: "application/pdf",
    fileDataBase64: PDF_BYTES.toString("base64"),
  });
});

test("a file whose content is not its declared type shows the unsupported-type message", async ({
  page,
}) => {
  await mockDocumentsApi(page, () => ({
    status: 415,
    json: {
      type: "about:blank",
      title: "Unsupported Media Type",
      status: 415,
      code: "UNSUPPORTED_MEDIA_TYPE",
    },
  }));
  await openUploadForm(page, "Renamed text file");
  await page.getByLabel("Select File").setInputFiles({
    name: "notes.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from("plain text, not a PDF"),
  });
  await submitUpload(page);

  await expect(page.locator("main").getByRole("alert")).toContainText(
    "This file type is not supported, or its content does not match its name.",
  );
});

test("a file over 15 MB is refused in the browser without a request", async ({
  page,
}) => {
  const api = await mockDocumentsApi(page, () => ({ status: 500, json: {} }));
  await openUploadForm(page, "Huge scan");
  await page.getByLabel("Select File").setInputFiles({
    name: "huge.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.alloc(15 * 1024 * 1024 + 1),
  });
  await submitUpload(page);

  await expect(page.locator("main").getByRole("alert")).toContainText(
    "The file is larger than 15 MB.",
  );
  expect(api.uploads).toHaveLength(0);
});

test("bulk payslips: an empty file is listed as rejected and never sent", async ({
  page,
}) => {
  const api = await mockDocumentsApi(page, () => ({ status: 500, json: {} }));
  await page.goto("/en/documents");
  await page.getByRole("button", { name: "Bulk Upload Payslips" }).click();
  await page.getByLabel("Bulk Payslip Upload & Matching").setInputFiles([
    {
      name: "12345678Z-2026-03.pdf",
      mimeType: "application/pdf",
      buffer: PDF_BYTES,
    },
    { name: "empty.pdf", mimeType: "application/pdf", buffer: Buffer.alloc(0) },
  ]);
  await page.getByRole("button", { name: "Test matching (dry run)" }).click();

  const rejectedRow = page.getByRole("row", { name: /empty\.pdf/ });
  await expect(rejectedRow).toContainText("Rejected");
  await expect(
    page.getByRole("row", { name: /12345678Z-2026-03\.pdf/ }),
  ).toContainText("Unmatched");
  expect(api.bulkBodies).toHaveLength(1);
  expect(api.bulkBodies[0]?.dryRun).toBe(true);
  expect(api.bulkBodies[0]?.files.map((f) => f.filename)).toEqual([
    "12345678Z-2026-03.pdf",
  ]);
});
