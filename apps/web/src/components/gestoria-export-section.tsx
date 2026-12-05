"use client";

import { useState, type FormEvent } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@librehr/ui";
import { GestoriaExportQuerySchema } from "@librehr/contracts";
import { apiClient } from "@/lib/api-client";
import { saveBlob } from "@/lib/time-export";

export function GestoriaExportSection() {
  const t = useTranslations("reports");
  const [status, setStatus] = useState<
    "idle" | "loading" | "invalid" | "error"
  >("idle");

  async function download(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (status === "loading") return;

    const fields = new FormData(event.currentTarget);
    const query = GestoriaExportQuerySchema.safeParse({
      periodYearMonth: fields.get("month"),
      format: fields.get("format"),
    });
    if (!query.success) {
      setStatus("invalid");
      return;
    }

    setStatus("loading");
    const { periodYearMonth, format } = query.data;
    try {
      const file =
        format === "xlsx"
          ? await apiClient.exportGestoriaXlsx(periodYearMonth)
          : new Blob(
              ["\uFEFF", await apiClient.exportGestoriaCsv(periodYearMonth)],
              {
                type: "text/csv;charset=utf-8",
              },
            );
      saveBlob(file, `gestoria-${periodYearMonth}.${format}`);
      setStatus("idle");
    } catch {
      setStatus("error");
    }
  }

  return (
    <section
      aria-labelledby="gestoria-title"
      className="space-y-4 rounded-card border border-border bg-surface p-6"
    >
      <div>
        <h2 id="gestoria-title" className="text-base font-semibold">
          {t("gestoriaTitle")}
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          {t("gestoriaDesc")}
        </p>
      </div>
      <form
        aria-labelledby="gestoria-title"
        onSubmit={download}
        className="space-y-3"
      >
        <fieldset
          disabled={status === "loading"}
          className="flex flex-wrap items-end gap-4"
        >
          <legend className="sr-only">{t("gestoriaTitle")}</legend>
          <label className="grid gap-1 text-sm">
            {t("gestoriaMonth")}
            <input
              type="month"
              name="month"
              className="min-h-11 rounded-input border border-border bg-background p-2 text-base"
              pattern="[0-9]{4}-(0[1-9]|1[0-2])"
              placeholder="YYYY-MM"
              aria-invalid={status === "invalid" || undefined}
              onChange={() => setStatus("idle")}
              required
            />
          </label>
          <label className="grid gap-1 text-sm">
            {t("gestoriaFormat")}
            <select
              name="format"
              defaultValue="csv"
              className="min-h-11 rounded-input border border-border bg-background p-2 text-base"
            >
              <option value="csv">CSV</option>
              <option value="xlsx">XLSX</option>
            </select>
          </label>
          <Button type="submit">
            {status === "loading" ? t("generating") : t("gestoriaDownload")}
          </Button>
        </fieldset>
        {(status === "invalid" || status === "error") && (
          <p role="alert" className="text-sm text-danger">
            {t(status === "invalid" ? "selectMonth" : "exportError")}
          </p>
        )}
      </form>
    </section>
  );
}
