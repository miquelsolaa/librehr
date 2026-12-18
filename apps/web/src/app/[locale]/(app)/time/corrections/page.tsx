"use client";

import * as React from "react";
import Link from "next/link";
import { useParams, useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { ArrowLeft } from "lucide-react";
import { getStoredSession } from "@/lib/auth";
import { getApiClient } from "@/lib/api-client";
import { localIsoDate } from "@/lib/format";
import {
  TIME_CORRECTIONS_MAX_PAGE_SIZE,
  type TimeCorrectionItem,
} from "@librehr/contracts";
import { CorrectionForm } from "./correction-form";
import { CorrectionsHistory } from "./corrections-history";

export default function TimeCorrectionsPage() {
  const params = useParams();
  const searchParams = useSearchParams();
  const locale = (params?.["locale"] as string | undefined) ?? "ca";
  const defaultDate = searchParams.get("date") ?? localIsoDate();
  // A clock action that was not recorded arrives with its own time and type.
  const timeParam = searchParams.get("time") ?? "";
  const defaultTime = /^([01]\d|2[0-3]):[0-5]\d$/.test(timeParam)
    ? timeParam
    : "18:00";
  const typeParam = searchParams.get("type");
  const defaultType =
    typeParam === "clock_in" ||
    typeParam === "break_start" ||
    typeParam === "break_end"
      ? typeParam
      : "clock_out";

  const t = useTranslations("timeTracking");

  const [corrections, setCorrections] = React.useState<TimeCorrectionItem[]>(
    [],
  );
  const [loading, setLoading] = React.useState(true);
  const [loadError, setLoadError] = React.useState(false);
  // Newest first, one page per call; a full page means there may be more.
  const [pagesLoaded, setPagesLoaded] = React.useState(0);
  const [hasMore, setHasMore] = React.useState(false);
  const [loadingMore, setLoadingMore] = React.useState(false);
  const [moreFailed, setMoreFailed] = React.useState(false);

  const fetchCorrections = React.useCallback(async () => {
    if (!getStoredSession()) {
      setLoading(false);
      return;
    }
    try {
      const first = await getApiClient().listTimeCorrections({
        page: 1,
        pageSize: TIME_CORRECTIONS_MAX_PAGE_SIZE,
      });
      setCorrections(first);
      setPagesLoaded(1);
      setHasMore(first.length === TIME_CORRECTIONS_MAX_PAGE_SIZE);
      setMoreFailed(false);
      setLoadError(false);
    } catch {
      // An empty history would hide pending corrections the person sent.
      setLoadError(true);
    } finally {
      setLoading(false);
    }
  }, []);

  React.useEffect(() => {
    void fetchCorrections();
  }, [fetchCorrections]);

  const loadMore = async () => {
    if (loadingMore) return;
    setLoadingMore(true);
    try {
      const page = pagesLoaded + 1;
      const next = await getApiClient().listTimeCorrections({
        page,
        pageSize: TIME_CORRECTIONS_MAX_PAGE_SIZE,
      });
      // A correction sent meanwhile shifts the pages: skip repeats.
      setCorrections((current) => {
        const seen = new Set(current.map((c) => c.id));
        return [...current, ...next.filter((c) => !seen.has(c.id))];
      });
      setPagesLoaded(page);
      setHasMore(next.length === TIME_CORRECTIONS_MAX_PAGE_SIZE);
      setMoreFailed(false);
    } catch {
      setMoreFailed(true);
    } finally {
      setLoadingMore(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-2">
        <Link
          href={`/${locale}/time`}
          className="flex items-center text-sm font-medium text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="mr-1 h-4 w-4" aria-hidden="true" />
          {t("backToTime")}
        </Link>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <CorrectionForm
          defaultType={defaultType}
          defaultDateTime={`${defaultDate}T${defaultTime}`}
          onSubmitted={fetchCorrections}
        />
        <CorrectionsHistory
          corrections={corrections}
          loading={loading}
          loadError={loadError}
          locale={locale}
          onRetry={() => void fetchCorrections()}
          more={{
            hasMore,
            loading: loadingMore,
            failed: moreFailed,
            onLoadMore: () => void loadMore(),
          }}
        />
      </div>
    </div>
  );
}
