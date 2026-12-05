"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { Button, PageHeader } from "@librehr/ui";
import {
  RetentionSettingsSchema,
  type RetentionSettings,
} from "@librehr/contracts";
import { apiClient } from "@/lib/api-client";

function statusOf(error: unknown): unknown {
  return typeof error === "object" && error !== null && "status" in error
    ? error.status
    : undefined;
}

export default function RetentionSettingsPage() {
  const t = useTranslations("retention");
  const [settings, setSettings] = useState<RetentionSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<"loadError" | "forbidden" | null>(
    null,
  );
  const [revision, setRevision] = useState(0);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      setSettings(
        RetentionSettingsSchema.parse(await apiClient.getRetentionSettings()),
      );
      setRevision((value) => value + 1);
    } catch (error) {
      setSettings(null);
      setLoadError(statusOf(error) === 403 ? "forbidden" : "loadError");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="space-y-6">
      <PageHeader title={t("title")} description={t("description")} />
      {loading && (
        <p role="status" className="text-sm text-muted-foreground">
          {t("loading")}
        </p>
      )}
      {loadError && (
        <div className="space-y-3">
          <p role="alert" className="text-sm text-danger">
            {t(loadError)}
          </p>
          {loadError === "loadError" && (
            <Button type="button" variant="outline" onClick={() => void load()}>
              {t("retry")}
            </Button>
          )}
        </div>
      )}
      {settings && (
        <>
          <ReportingPeriods
            key={revision}
            initial={settings}
            onSaved={setSettings}
          />
          <RunSummary report={settings.lastRun} />
        </>
      )}
    </div>
  );
}

function ReportingPeriods({
  initial,
  onSaved,
}: {
  initial: RetentionSettings;
  onSaved: (settings: RetentionSettings) => void;
}) {
  const t = useTranslations("retention");
  const format = useFormatter();
  const [status, setStatus] = useState<
    "idle" | "saving" | "saved" | "saveError" | "periodLocked"
  >("idle");

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (status === "saving") return;

    const fields = new FormData(event.currentTarget);
    const periods = initial.policies.flatMap(
      ({ category, retentionDays, enforcementEnabled }) => {
        if (enforcementEnabled) return [];
        const value = Number(fields.get(category));
        return value === retentionDays
          ? []
          : [{ category, retentionDays: value }];
      },
    );
    if (periods.length === 0) return;

    setStatus("saving");
    try {
      onSaved(
        RetentionSettingsSchema.parse(
          await apiClient.updateRetentionSettings({ periods }),
        ),
      );
      setStatus("saved");
    } catch (error) {
      setStatus(statusOf(error) === 409 ? "periodLocked" : "saveError");
    }
  }

  return (
    <section
      aria-labelledby="retention-periods"
      className="space-y-4 rounded-card border border-border bg-surface p-5 sm:p-6"
    >
      <h2 id="retention-periods" className="text-base font-semibold">
        {t("periods")}
      </h2>
      <form
        aria-labelledby="retention-periods"
        className="space-y-4"
        onSubmit={save}
        onChange={() => setStatus("idle")}
      >
        <div className="divide-y divide-border border-y border-border">
          {initial.policies.map((policy) => {
            const id = `retention-${policy.category}`;
            return (
              <div
                key={id}
                className="grid gap-2 py-3 sm:grid-cols-[1fr_auto] sm:items-center"
              >
                <div>
                  <label htmlFor={id} className="text-sm font-medium">
                    {t(`categories.${policy.category}`)}
                  </label>
                  <p
                    id={`${id}-details`}
                    className="text-sm text-muted-foreground"
                  >
                    {t("defaultDays", {
                      days: format.number(policy.defaultDays),
                    })}
                    {policy.legalMinimumDays !== null && (
                      <>
                        {" "}
                        {t("minimumDays", {
                          days: format.number(policy.legalMinimumDays),
                        })}
                      </>
                    )}
                    {policy.enforcementEnabled && <> {t("periodLocked")}</>}
                  </p>
                </div>
                <input
                  key={`${id}:${policy.retentionDays}:${policy.enforcementEnabled}`}
                  id={id}
                  name={policy.category}
                  type="number"
                  inputMode="numeric"
                  min={policy.legalMinimumDays ?? 1}
                  max={initial.maxDays}
                  step={1}
                  defaultValue={policy.retentionDays}
                  aria-describedby={`${id}-details`}
                  disabled={policy.enforcementEnabled || status === "saving"}
                  required
                  className="min-h-11 w-full rounded-input border border-border bg-background px-3 text-base sm:w-28"
                />
              </div>
            );
          })}
        </div>
        <Button type="submit" disabled={status === "saving"}>
          {t(status === "saving" ? "saving" : "save")}
        </Button>
        {status === "saved" && (
          <p role="status" className="text-sm">
            {t("saved")}
          </p>
        )}
        {(status === "periodLocked" || status === "saveError") && (
          <p role="alert" className="text-sm text-danger">
            {t(status)}
          </p>
        )}
      </form>
    </section>
  );
}

function RunSummary({ report }: { report: RetentionSettings["lastRun"] }) {
  const t = useTranslations("retention");
  const format = useFormatter();
  return (
    <section
      aria-labelledby="retention-last-run"
      className="space-y-3 rounded-card border border-border bg-surface p-5 sm:p-6"
    >
      <h2 id="retention-last-run" className="text-base font-semibold">
        {t("lastRun")}
      </h2>
      {report ? (
        <>
          <p className="text-sm text-muted-foreground">
            <time dateTime={report.runDate}>
              {format.dateTime(new Date(report.runDate), {
                dateStyle: "long",
                timeZone: "UTC",
              })}
            </time>{" "}
            {t(report.enforced ? "enforcementRun" : "reportOnly")}
          </p>
          <dl className="divide-y divide-border border-y border-border">
            {Object.entries(report.categories).map(
              ([category, row]) =>
                row && (
                  <div
                    key={category}
                    className="grid gap-1 py-2 text-sm sm:grid-cols-2"
                  >
                    <dt>{t(`categories.${category}`)}</dt>
                    <dd className="text-muted-foreground sm:text-right">
                      {t("eligible", { count: row.eligible })}
                      {row.heldBack !== undefined && (
                        <> {t("heldBack", { count: row.heldBack })}</>
                      )}
                      {row.affected > 0 && (
                        <> {t("affected", { count: row.affected })}</>
                      )}
                    </dd>
                  </div>
                ),
            )}
          </dl>
        </>
      ) : (
        <p className="text-sm text-muted-foreground">{t("noReport")}</p>
      )}
    </section>
  );
}
