"use client";

import { Button } from "@librehr/ui";
import { useTranslations } from "next-intl";

export function DirectoryPagination({
  page,
  lastPage,
  loading,
  range,
  onPageChange,
}: {
  page: number;
  lastPage: number;
  loading: boolean;
  range: { first: number; last: number; total: number } | null;
  onPageChange: (page: number) => void;
}) {
  const t = useTranslations("people");
  const previousUnavailable = loading || page <= 1;
  const nextUnavailable = loading || page >= lastPage;

  return (
    <nav
      aria-label={t("directoryPages")}
      className="flex flex-wrap items-center justify-between gap-3"
    >
      <Button
        type="button"
        variant="outline"
        aria-disabled={previousUnavailable}
        className="min-h-11 aria-disabled:opacity-50"
        onClick={() => {
          if (!previousUnavailable) onPageChange(page - 1);
        }}
      >
        {t("previousPage")}
      </Button>
      <span role="status" className="text-sm text-muted-foreground">
        {range && t("pageRange", range)}
      </span>
      <Button
        type="button"
        variant="outline"
        aria-disabled={nextUnavailable}
        className="min-h-11 aria-disabled:opacity-50"
        onClick={() => {
          if (!nextUnavailable) onPageChange(page + 1);
        }}
      >
        {t("nextPage")}
      </Button>
    </nav>
  );
}
