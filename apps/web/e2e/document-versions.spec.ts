import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { mockRoute, seedProfile } from "./support/mock-api";

const documentId = "00000000-0000-4000-8000-000000000001";
const uploader = "00000000-0000-4000-8000-000000000002";
const createdAt = "2026-03-01T10:00:00Z";
const bytes = Buffer.from("%PDF-1.7\n");
const first = {
  id: "00000000-0000-4000-8000-000000000003",
  documentId,
  versionNumber: 1,
  filename: "contract-v1.pdf",
  mimeType: "application/pdf",
  sizeBytes: bytes.length,
  uploadedById: uploader,
  createdAt,
};

async function mockVersions(page: Page, failUpload = false) {
  let history = [first];
  const item = () => ({
    id: documentId,
    employeeId: uploader,
    employeeName: "Employee",
    title: "Contract",
    category: "contracts",
    audienceType: "individual",
    createdById: uploader,
    latestVersionNumber: history[0]!.versionNumber,
    latestFilename: history[0]!.filename,
    latestMimeType: first.mimeType,
    latestSizeBytes: first.sizeBytes,
    createdAt,
    updatedAt: createdAt,
  });
  await mockRoute(page, "**/v1/documents**", (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (path === "/v1/documents") return route.fulfill({ json: [item()] });
    if (path.endsWith("/versions") && req.method() === "POST") {
      if (failUpload)
        return route.fulfill({
          status: 503,
          json: { code: "MALWARE_SCAN_UNAVAILABLE", status: 503 },
        });
      expect(req.postDataJSON()).toMatchObject({
        filename: "contract-v2.pdf",
        mimeType: first.mimeType,
        fileDataBase64: bytes.toString("base64"),
      });
      history = [
        {
          ...first,
          id: "00000000-0000-4000-8000-000000000004",
          versionNumber: 2,
          filename: "contract-v2.pdf",
        },
        first,
      ];
      return route.fulfill({ status: 201, json: item() });
    }
    if (path.endsWith("/versions")) return route.fulfill({ json: history });
    if (path.endsWith("/download")) {
      const file = path.endsWith("/1/download") ? first : history[0]!;
      return route.fulfill({
        json: {
          ...file,
          id: documentId,
          fileDataBase64: bytes.toString("base64"),
        },
      });
    }
    return route.fulfill({ status: 404, json: {} });
  });
}

test("administrators can replace the file and download an earlier version", async ({
  page,
}) => {
  await seedProfile(page, { role: "admin" });
  await mockVersions(page);
  await page.goto("/en/documents");
  const trigger = page.getByRole("button", { name: "Versions of Contract" });
  await trigger.press("Enter");
  const panel = page.getByRole("dialog", { name: "Version history" });
  await expect(panel.getByText("contract-v1.pdf")).toBeVisible();
  await panel.getByLabel("Replacement file").setInputFiles({
    name: "contract-v2.pdf",
    mimeType: first.mimeType,
    buffer: bytes,
  });
  await panel.getByRole("button", { name: "Upload replacement" }).click();
  await expect(panel.getByText("New version saved.")).toBeVisible();
  await expect(panel.getByText("contract-v2.pdf")).toBeVisible();
  const [file] = await Promise.all([
    page.waitForEvent("download"),
    panel.getByRole("button", { name: "Download version 1" }).click(),
  ]);
  expect(file.suggestedFilename()).toBe("contract-v1.pdf");
  const axe = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  expect(axe.violations).toEqual([]);

  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
  await expect(
    page.getByRole("row").filter({ hasText: "Contract" }),
  ).toContainText("contract-v2.pdf");
});

test("a failed replacement keeps the current file visible", async ({
  page,
}) => {
  await seedProfile(page, { role: "admin" });
  await mockVersions(page, true);
  await page.goto("/en/documents");
  await page.getByRole("button", { name: "Versions of Contract" }).click();
  const panel = page.getByRole("dialog", { name: "Version history" });
  await panel.getByLabel("Replacement file").setInputFiles({
    name: "contract-v2.pdf",
    mimeType: first.mimeType,
    buffer: bytes,
  });
  await panel.getByRole("button", { name: "Upload replacement" }).click();
  await expect(panel.getByRole("alert")).toContainText(/scan/i);
  await expect(panel.getByText("contract-v1.pdf")).toBeVisible();
  await expect(panel.getByText("New version saved.")).toHaveCount(0);
});

test("employees can download the current file and do not see history actions", async ({
  page,
}) => {
  await seedProfile(page, { role: "employee" });
  await mockVersions(page);
  await page.goto("/en/documents");
  const [file] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: "Download Contract" }).click(),
  ]);
  expect(file.suggestedFilename()).toBe("contract-v1.pdf");
  await expect(
    page.getByRole("button", { name: "Versions of Contract" }),
  ).toHaveCount(0);
});

test("document history and download are operable with a keyboard", async ({
  page,
}) => {
  await seedProfile(page, { role: "admin" });
  await mockVersions(page);
  await page.goto("/en/documents");
  const trigger = page.getByRole("button", { name: "Versions of Contract" });
  await expect(trigger).toBeVisible();
  for (
    let i = 0;
    i < 80 && !(await trigger.evaluate((el) => el === document.activeElement));
    i++
  ) {
    await page.keyboard.press("Tab");
  }
  await expect(trigger).toBeFocused();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Version history" });
  await expect(dialog.getByText("contract-v1.pdf")).toBeVisible();
  const download = dialog.getByRole("button", { name: "Download version 1" });
  for (
    let i = 0;
    i < 20 && !(await download.evaluate((el) => el === document.activeElement));
    i++
  ) {
    await page.keyboard.press("Tab");
  }
  await expect(download).toBeFocused();
  const [file] = await Promise.all([
    page.waitForEvent("download"),
    page.keyboard.press("Enter"),
  ]);
  expect(file.suggestedFilename()).toBe("contract-v1.pdf");
  const axe = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();
  expect(axe.violations).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
});
