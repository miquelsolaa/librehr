import { getTranslations } from "next-intl/server";
import { Skeleton } from "@librehr/ui";

/**
 * Placeholder while a page under the shell is being prepared (DESIGN.md §4:
 * loading is a skeleton). Shaped like a page header over a block of content
 * so the layout does not jump when the page arrives.
 */
export default async function AppLoading() {
  const t = await getTranslations("errors");
  return (
    <div role="status" className="space-y-8">
      <span className="sr-only">{t("pageLoading")}</span>
      <div aria-hidden="true" className="space-y-3">
        <Skeleton className="h-8 w-56 max-w-full" />
        <Skeleton className="h-4 w-80 max-w-full" />
      </div>
      <div aria-hidden="true" className="space-y-3">
        <Skeleton className="h-24 w-full rounded-card" />
        <Skeleton className="h-64 w-full rounded-card" />
      </div>
    </div>
  );
}
