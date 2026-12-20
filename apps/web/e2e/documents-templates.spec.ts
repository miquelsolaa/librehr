import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { mockRoute, seedProfile } from "./support/mock-api";

// DOC-006 / DOC-007: acknowledgements are sent once, the templates tab loads
// once, and the employee picker reaches everyone, not only the first page.

const TIMESTAMP = "2026-01-15T09:00:00.000Z";

const template = {
  id: "00000000-0000-4000-8000-0000000000c1",
  organizationId: "00000000-0000-4000-8000-000000000001",
  name: "Employment certificate",
  category: "certificates",
  description: null,
  content: "{{employee.name}} works here.",
  createdAt: TIMESTAMP,
  updatedAt: TIMESTAMP,
};

const policy = {
  id: "00000000-0000-4000-8000-0000000000d1",
  title: "Code of conduct",
  category: "company_policies",
  employeeName: null,
  latestFilename: "conduct.pdf",
  latestSizeBytes: 2048,
  createdAt: TIMESTAMP,
};

function employee(index: number, firstName = "Person") {
  return {
    id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
    firstName,
    lastName: `Example ${index}`,
    email: `person${index}@example.invalid`,
    jobTitle: "Technician",
    departmentName: null,
    status: "active",
  };
}

/** A directory of 150 people served 50 at a time, filtered by `search`. */
async function mockDirectory(page: Page) {
  const queries: URLSearchParams[] = [];
  const everyone = [
    ...Array.from({ length: 149 }, (_, i) => employee(i + 1)),
    employee(150, "Zuriñe"),
  ];
  await mockRoute(page, "**/v1/employees**", (route) => {
    const query = new URL(route.request().url()).searchParams;
    queries.push(query);
    const search = (query.get("search") ?? "").toLowerCase();
    const matches = everyone.filter((e) =>
      `${e.firstName} ${e.lastName}`.toLowerCase().includes(search),
    );
    const pageSize = Number(query.get("pageSize") ?? 50);
    return route.fulfill({
      json: {
        items: matches.slice(0, pageSize),
        total: matches.length,
        page: 1,
        pageSize,
      },
    });
  });
  return queries;
}

test("the templates tab loads its templates once", async ({ page }) => {
  await seedProfile(page, { role: "admin" });
  await mockDirectory(page);
  await mockRoute(page, "**/v1/documents**", (route) =>
    route.fulfill({ json: [] }),
  );
  let templateLoads = 0;
  await mockRoute(page, "**/v1/documents/templates**", (route) => {
    templateLoads += 1;
    return route.fulfill({ json: [template] });
  });

  await page.goto("/en/documents");
  await page.getByRole("button", { name: "Templates & Generation" }).click();
  await expect(page.getByText("Employment certificate")).toBeVisible();
  await page.waitForLoadState("networkidle");
  expect(templateLoads).toBe(1);
});

test("the generate dialog finds an employee beyond the first page", async ({
  page,
}) => {
  await seedProfile(page, { role: "admin" });
  const queries = await mockDirectory(page);
  await mockRoute(page, "**/v1/documents**", (route) =>
    route.fulfill({ json: [] }),
  );
  await mockRoute(page, "**/v1/documents/templates**", (route) =>
    route.fulfill({ json: [template] }),
  );
  let rendered: { employeeId?: string } | undefined;
  await mockRoute(page, "**/v1/documents/templates/*/render", (route) => {
    rendered = route.request().postDataJSON() as { employeeId?: string };
    return route.fulfill({
      json: { renderedContent: "Zuriñe works here.", documentId: null },
    });
  });

  await page.goto("/en/documents");
  await page.getByRole("button", { name: "Templates & Generation" }).click();
  await page.getByRole("button", { name: "Generate" }).first().click();
  const dialog = page.getByRole("dialog");
  // The cap is said out loud instead of hiding 100 people.
  await expect(dialog.getByText("Showing 50 of 150")).toBeVisible();
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  expect(results.violations).toEqual([]);

  await dialog.getByLabel("Search employees").fill("zuri");
  await expect.poll(() => queries.at(-1)?.get("search") ?? null).toBe("zuri");
  const select = dialog.getByLabel("Select Employee");
  await expect(select.locator("option", { hasText: "Zuriñe" })).toHaveCount(1);
  await select.selectOption({ label: "Zuriñe Example 150 — Technician" });
  await dialog.getByRole("button", { name: "Update Preview" }).click();
  await expect(dialog.getByText("Zuriñe works here.")).toBeVisible();
  expect(rendered?.employeeId).toBe(employee(150).id);
});

test("acknowledging a document twice in a row sends one request", async ({
  page,
}) => {
  await seedProfile(page, { role: "employee" });
  await mockRoute(page, "**/v1/documents**", (route) =>
    route.fulfill({ json: [policy] }),
  );
  let acknowledgements = 0;
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await mockRoute(page, "**/v1/documents/*/acknowledge", async (route) => {
    acknowledgements += 1;
    await held;
    return route.fulfill({
      json: { success: true, acknowledgedAt: TIMESTAMP },
    });
  });

  await page.goto("/en/documents");
  const acknowledge = page.getByRole("button", { name: "Acknowledge" });
  await acknowledge.dblclick();
  await expect.poll(() => acknowledgements).toBeGreaterThan(0);
  await expect(acknowledge).toBeDisabled();
  release();
  await expect(page.getByText("Acknowledged")).toBeVisible();
  expect(acknowledgements).toBe(1);
});
