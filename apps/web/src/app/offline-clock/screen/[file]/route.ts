import { getTranslations } from "next-intl/server";
import { locales } from "@librehr/i18n";

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

export const dynamic = "force-static";
export const dynamicParams = false;

export function generateStaticParams() {
  return locales.map((locale) => ({ file: `${locale}.html` }));
}

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ file: string }> },
) {
  const { file } = await params;
  const locale = locales.find((value) => file === `${value}.html`);
  if (!locale) return new Response(null, { status: 404 });

  const t = await getTranslations({ locale, namespace: "timeTracking" });
  const auth = await getTranslations({ locale, namespace: "auth" });
  return new Response(
    `<!doctype html>
<html lang="${locale}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(t("offlineTitle"))} · LibreHR</title>
  <link rel="stylesheet" href="/offline-clock/style.css">
  <script type="module" src="/offline-clock/client.js"></script>
</head>
<body>
  <main>
    <header>
      <p>LibreHR</p>
      <h1>${escapeHtml(t("offlineTitle"))}</h1>
    </header>
    <p>${escapeHtml(t("offlineDescription"))}</p>
    <p id="unavailable">${escapeHtml(t("offlineSetupRequired"))}</p>
    <div role="status">
      <p data-status="clocked_out" hidden>${escapeHtml(t("statusClockedOut"))}</p>
      <p data-status="clocked_in" hidden>${escapeHtml(t("statusClockedIn"))}</p>
      <p data-status="on_break" hidden>${escapeHtml(t("statusOnBreak"))}</p>
      <p id="pending" hidden>${escapeHtml(t("offlineSavedLocally"))}</p>
    </div>
    <div>
      <button type="button" data-when="clocked_out" data-event="clock_in" hidden>${escapeHtml(t("clockIn"))}</button>
      <button type="button" data-when="clocked_in" data-event="break_start" hidden>${escapeHtml(t("startBreak"))}</button>
      <button type="button" data-when="clocked_in" data-event="clock_out" hidden>${escapeHtml(t("clockOut"))}</button>
      <button type="button" data-when="on_break" data-event="break_end" hidden>${escapeHtml(t("endBreak"))}</button>
    </div>
    <p id="error" role="alert" hidden>${escapeHtml(t("actionFailed"))}</p>
    <p>
      <a id="open-app" href="/${locale}/time">${escapeHtml(t("offlineOpenApp"))}</a>
      <a id="sign-in" href="/${locale}/sign-in">${escapeHtml(auth("signInButton"))}</a>
    </p>
  </main>
</body>
</html>`,
    {
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy":
          "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'",
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
        "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
      },
    },
  );
}
