"use client";

import * as React from "react";
import Link from "next/link";
import { useParams, useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { ArrowLeft } from "lucide-react";
import { getStoredSession } from "@/lib/auth";
import { getApiClient } from "@/lib/api-client";
import { localIsoDate } from "@/lib/format";
import type { TimeCorrectionItem } from "@librehr/contracts";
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

  const fetchCorrections = React.useCallback(async () => {
    if (!getStoredSession()) {
      setLoading(false);
      return;
    }
    try {
      setCorrections(await getApiClient().listTimeCorrections());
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
        />
      </div>
    </div>
  );
}
