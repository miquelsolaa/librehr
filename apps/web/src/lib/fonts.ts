import localFont from "next/font/local";

/**
 * The Latin faces of the two brand fonts, loaded through `next/font` so the
 * first page preloads them instead of discovering them after the CSS
 * (DESIGN.md §2.3, performance budget). The files are the self-hosted ones
 * from `@fontsource-variable/*`: nothing is fetched from a third party.
 *
 * `next/font` gives each face a generated family name, exposed as a CSS
 * variable that leads the `--font-sans` / `--font-display` stacks
 * (packages/config/tailwind/theme.css). Characters outside Latin fall
 * through to the "Inter Variable" / "Bricolage Grotesque Variable" families
 * that the locale layout still imports, which is why the metric-adjusted
 * fallback is off: it would claim those characters first.
 */
const interLatin = localFont({
  src: "../../node_modules/@fontsource-variable/inter/files/inter-latin-wght-normal.woff2",
  weight: "100 900",
  style: "normal",
  display: "swap",
  variable: "--font-inter-latin",
  adjustFontFallback: false,
  fallback: [],
});

const bricolageLatin = localFont({
  src: "../../node_modules/@fontsource-variable/bricolage-grotesque/files/bricolage-grotesque-latin-wght-normal.woff2",
  weight: "200 800",
  style: "normal",
  display: "swap",
  variable: "--font-bricolage-latin",
  adjustFontFallback: false,
  fallback: [],
});

/** Class names for `<html>` that define the two font variables. */
export const fontVariables = `${interLatin.variable} ${bricolageLatin.variable}`;
