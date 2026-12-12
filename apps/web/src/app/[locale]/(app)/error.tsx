"use client";

import { useTranslations } from "next-intl";
import { ErrorState } from "@librehr/ui";

/**
 * Shown in place of a page that threw while rendering (DESIGN.md §4: what
 * happened, retry, support hint). The shell around it stays usable, so the
 * person can retry or go somewhere else. Nothing about the error itself is
 * shown: it may carry internal detail.
 */
export default function AppError({
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const t = useTranslations("errors");
  return (
    <ErrorState
      title={t("pageErrorTitle")}
      description={t("pageErrorDescription")}
      supportHint={t("pageErrorSupport")}
      retryLabel={t("pageErrorRetry")}
      onRetry={reset}
    />
  );
}
