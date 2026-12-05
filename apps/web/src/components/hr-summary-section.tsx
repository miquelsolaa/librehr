"use client";

import { useState, type FormEvent } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { Button } from "@librehr/ui";
import {
  ReportsSummaryQuerySchema,
  ReportsSummaryResponseSchema,
  type ReportsSummaryResponse,
} from "@librehr/contracts";
import { apiClient } from "@/lib/api-client";

export function HrSummarySection() {
  const t = useTranslations("reports");
  const [startDate, setStartDate] = useState("");
  const [report, setReport] = useState<ReportsSummaryResponse | null>(null);
  const [status, setStatus] = useState<"idle" | "loading" | "error">("idle");

  function clearReport() {
    setReport(null);
    setStatus("idle");
  }

  async function loadSummary(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (status === "loading") return;

    const fields = new FormData(event.currentTarget);
    const range = ReportsSummaryQuerySchema.safeParse({
      startDate: fields.get("startDate"),
      endDate: fields.get("endDate"),
    });
    setReport(null);
    if (!range.success) {
      setStatus("error");
      return;
    }

    setStatus("loading");
    try {
      const { startDate, endDate } = range.data;
      setReport(
        ReportsSummaryResponseSchema.parse(
          await apiClient.getReportsSummary(startDate, endDate),
        ),
      );
      setStatus("idle");
    } catch {
      setStatus("error");
    }
  }

  return (
    <section
      aria-labelledby="hr-summary-title"
      className="space-y-4 rounded-card border border-border bg-surface p-6"
    >
      <h2 id="hr-summary-title" className="text-base font-semibold">
        {t("summaryTitle")}
      </h2>
      <form
        aria-labelledby="hr-summary-title"
        onSubmit={loadSummary}
        className="space-y-3"
      >
        <fieldset
          disabled={status === "loading"}
          className="flex flex-wrap items-end gap-4"
        >
          <legend className="sr-only">{t("summaryTitle")}</legend>
          <label className="grid gap-1 text-sm">
            {t("headcountStart")}
            <input
              name="startDate"
              type="date"
              onChange={(event) => {
                setStartDate(event.target.value);
                clearReport();
              }}
              className="min-h-11 rounded-input border border-border bg-background p-2 text-base"
              required
            />
          </label>
          <label className="grid gap-1 text-sm">
            {t("headcountEnd")}
            <input
              name="endDate"
              type="date"
              min={startDate}
              onChange={clearReport}
              className="min-h-11 rounded-input border border-border bg-background p-2 text-base"
              required
            />
          </label>
          <Button type="submit">
            {t(status === "loading" ? "loading" : "summarySubmit")}
          </Button>
        </fieldset>
        {status === "error" && (
          <p role="alert" className="text-sm text-danger">
            {t("summaryError")}
          </p>
        )}
      </form>
      {report && <SummaryFigures report={report} />}
    </section>
  );
}

function SummaryFigures({ report }: { report: ReportsSummaryResponse }) {
  const t = useTranslations("reports");
  const format = useFormatter();
  const number = (value: number) =>
    format.number(value, { maximumFractionDigits: 2 });
  const percent = (value: number) =>
    format.number(value / 100, { style: "percent", maximumFractionDigits: 2 });
  return (
    <div className="space-y-4 border-t border-border pt-4">
      <p className="sr-only" role="status">
        {t("summaryLoaded")}
      </p>
      <dl className="grid grid-cols-2 gap-4 sm:grid-cols-3">
        {(
          [
            ["headcountTurnover", percent(report.turnover.turnoverRatePercent)],
            ["kpiAbsenceRate", percent(report.absences.absenceRatePercent)],
            ["kpiTotalAbsences", number(report.absences.absentDays)],
            ["kpiPlannedDays", number(report.absences.plannedDays)],
            [
              "summaryOvertimeHours",
              number(report.overtime.overtimeMinutes / 60),
            ],
            [
              "summaryMissingSchedule",
              number(report.overtime.employeesWithoutSchedule),
            ],
          ] as const
        ).map(([label, value]) => (
          <div key={label}>
            <dt className="text-sm text-muted-foreground">{t(label)}</dt>
            <dd className="text-xl font-semibold">{value}</dd>
          </div>
        ))}
      </dl>
      {report.absences.byDepartment.length > 0 && (
        <div>
          <h3 className="mb-2 text-sm font-semibold">
            {t("summaryAbsenceByDepartment")}
          </h3>
          <ul className="divide-y divide-border border-y border-border text-sm">
            {report.absences.byDepartment.map((row) => (
              <li
                key={row.departmentId ?? ""}
                className="flex flex-wrap justify-between gap-x-4 gap-y-1 py-2"
              >
                <span>{row.departmentName ?? t("summaryNoDepartment")}</span>
                <span className="text-muted-foreground">
                  {row.absenceRatePercent === null
                    ? t("summaryWithheld")
                    : percent(row.absenceRatePercent)}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
