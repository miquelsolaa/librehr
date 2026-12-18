"use client";

import type * as React from "react";
import { useLocale, useTranslations } from "next-intl";
import { useApiQuery } from "@/lib/use-api-query";
import { formatDate } from "@/lib/format";

/**
 * ADM-002: result of the newest daily verification of the audit log's hash
 * chain, so an administrator learns of a break without database access.
 */
export function AuditChainStatus() {
  const t = useTranslations("auditExport");
  const locale = useLocale();
  const { data, error } = useApiQuery("audit:chain-status", (client) =>
    client.getAuditChainStatus(),
  );

  let content: React.ReactNode = null;
  if (error) {
    content = (
      <p className="text-sm text-muted-foreground">{t("chainError")}</p>
    );
  } else if (data && data.lastRun === null) {
    content = (
      <p className="text-sm text-muted-foreground">{t("chainNever")}</p>
    );
  } else if (data?.lastRun) {
    // runDate is a calendar day: format it as such, never shifted by zone.
    const date = formatDate(data.lastRun.runDate, locale, { timeZone: "UTC" });
    content =
      data.lastRun.status === "verified" ? (
        <p role="status" className="text-sm text-success">
          {t("chainVerified", { date, count: data.lastRun.linksChecked })}
        </p>
      ) : (
        <p role="alert" className="text-sm text-danger">
          {t("chainTampered", { date, count: data.lastRun.problemCount })}
        </p>
      );
  }

  return (
    <section aria-labelledby="audit-chain-status-title" className="space-y-1">
      <h2 id="audit-chain-status-title" className="text-base font-semibold">
        {t("chainTitle")}
      </h2>
      {content}
    </section>
  );
}
