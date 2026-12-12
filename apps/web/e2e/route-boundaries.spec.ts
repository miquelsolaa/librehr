import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

// An address that matches no page gets a localized, accessible "not found"
// page with a real 404 status, instead of the framework's default.

const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];

const cases = [
  { locale: "en", title: "Page not found", home: "Go to home" },
  { locale: "ca", title: "No s'ha trobat la pàgina", home: "Ves a l'inici" },
  { locale: "es", title: "Página no encontrada", home: "Ir al inicio" },
];

for (const { locale, title, home } of cases) {
  test(`an unknown address shows the not-found page (${locale})`, async ({
    page,
  }) => {
    const response = await page.goto(`/${locale}/no-such-page/at-all`);
    expect(response?.status()).toBe(404);
    await expect(page.locator("html")).toHaveAttribute("lang", locale);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(title);
    await expect(page.getByRole("link", { name: home })).toHaveAttribute(
      "href",
      `/${locale}/home`,
    );
  });
}

test("the not-found page is keyboard operable and passes axe", async ({
  page,
}) => {
  await page.goto("/en/no-such-page");
  await expect(
    page.getByRole("heading", { name: "Page not found" }),
  ).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("link", { name: "Go to home" })).toBeFocused();
  const results = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
  expect(results.violations).toEqual([]);
});
