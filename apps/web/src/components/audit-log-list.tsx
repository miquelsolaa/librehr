"use client";

import * as React from "react";
import { useLocale, useTranslations } from "next-intl";
import { Button } from "@librehr/ui";
import type { AuditLogEntry } from "@librehr/contracts";
import { apiClient } from "@/lib/api-client";
import { formatDateTime } from "@/lib/format";

/** Rows per request; the list continues with the last row's cursor. */
const PAGE_SIZE = 50;

export interface AuditLogFilterValues {
  resourceType?: string;
  resourceId?: string;
  from?: string;
  to?: string;
}

/**
 * ADM-002: the entries the filters match, newest first, loaded a page at a
 * time. `filters` is the set applied when "Show entries" was pressed, so
 * typing in the form does not reload the list.
 */
export function AuditLogList({ filters }: { filters: AuditLogFilterValues }) {
  const t = useTranslations("auditExport");
  const locale = useLocale();
  const [entries, setEntries] = React.useState<AuditLogEntry[]>([]);
  const [hasMore, setHasMore] = React.useState(false);
  const [loading, setLoading] = React.useState(true);
  const [failed, setFailed] = React.useState(false);

  const load = React.useCallback(
    async (after: AuditLogEntry | undefined, isCurrent: () => boolean) => {
      setLoading(true);
      setFailed(false);
      try {
        const page = await apiClient.listAuditLog({
          ...filters,
          limit: PAGE_SIZE,
          ...(after ? { cursor: after.cursor } : {}),
        });
        if (!isCurrent()) return;
        setEntries((shown) => (after ? [...shown, ...page] : page));
        setHasMore(page.length === PAGE_SIZE);
      } catch {
        if (isCurrent()) setFailed(true);
      } finally {
        if (isCurrent()) setLoading(false);
      }
    },
    [filters],
  );

  React.useEffect(() => {
    let current = true;
    setEntries([]);
    setHasMore(false);
    void load(undefined, () => current);
    return () => {
      current = false;
    };
  }, [load]);

  return (
    <div className="space-y-3">
      {entries.length > 0 && (
        // Focusable so a keyboard user can scroll the table sideways at 360 px.
        <div
          role="region"
          aria-label={t("listTitle")}
          tabIndex={0}
          className="overflow-x-auto rounded-md border border-border"
        >
          <table className="w-full text-left text-sm">
            <thead className="text-muted-foreground">
              <tr>
                <th scope="col" className="px-3 py-2 font-medium">
                  {t("columnDate")}
                </th>
                <th scope="col" className="px-3 py-2 font-medium">
                  {t("columnAction")}
                </th>
                <th scope="col" className="px-3 py-2 font-medium">
                  {t("columnResource")}
                </th>
                <th scope="col" className="px-3 py-2 font-medium">
                  {t("columnActor")}
                </th>
              </tr>
            </thead>
            <tbody>
              {entries.map((entry) => (
                <tr key={entry.id} className="border-t border-border">
                  <td className="whitespace-nowrap px-3 py-2">
                    {formatDateTime(entry.createdAt, locale)}
                  </td>
                  <td className="px-3 py-2">{entry.action}</td>
                  <td className="break-all px-3 py-2">
                    {entry.resourceType}
                    {entry.resourceId ? ` ${entry.resourceId}` : ""}
                  </td>
                  <td className="break-all px-3 py-2">
                    {entry.actorId ?? t("noActor")}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p role="status" className="text-sm text-muted-foreground">
        {loading
          ? t("loading")
          : failed
            ? ""
            : entries.length === 0
              ? t("empty")
              : t("shown", { count: entries.length })}
      </p>
      {failed && (
        <p role="alert" className="text-sm text-danger">
          {t("listError")}
        </p>
      )}
      {(hasMore || failed) && !loading && (
        <Button
          type="button"
          variant="outline"
          onClick={() => void load(entries.at(-1), () => true)}
        >
          {failed ? t("retry") : t("loadMore")}
        </Button>
      )}
    </div>
  );
}
