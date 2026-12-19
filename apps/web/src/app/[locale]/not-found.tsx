import Link from "next/link";
import { getLocale, getTranslations } from "next-intl/server";
import { Button, LibreHRMark } from "@librehr/ui";

/**
 * A localized "page not found" for any address under a locale. Rendered
 * inside the locale layout, outside the app shell: the address may not
 * belong to a signed-in area at all.
 */
export default async function NotFound() {
  const locale = await getLocale();
  const t = await getTranslations("errors");
  return (
    <main className="mx-auto flex min-h-screen w-full max-w-xl flex-col justify-center gap-6 p-6">
      <LibreHRMark size={40} aria-hidden="true" className="text-primary" />
      <div className="space-y-2">
        <h1 className="font-display text-2xl font-semibold tracking-tight text-foreground sm:text-3xl">
          {t("pageNotFoundTitle")}
        </h1>
        <p className="max-w-prose text-sm text-muted-foreground">
          {t("pageNotFoundDescription")}
        </p>
      </div>
      <div>
        <Button asChild>
          <Link href={`/${locale}/home`}>{t("pageNotFoundHome")}</Link>
        </Button>
      </div>
    </main>
  );
}
