// The "import employees" tab of the onboarding page: CSV box, validate and
// apply buttons, and the validation report.
import { useTranslations } from "next-intl";
import { CheckCircle2, AlertTriangle } from "lucide-react";
import { Button } from "@librehr/ui";
import type { EmployeeImportValidationResponse } from "@librehr/contracts";

export function ImportPanel({
  csvContent,
  onCsvChange,
  importReport,
  importSuccess,
  validating,
  onValidate,
}: {
  csvContent: string;
  onCsvChange: (value: string) => void;
  importReport: EmployeeImportValidationResponse | null;
  importSuccess: string | null;
  validating: boolean;
  onValidate: (dryRun: boolean) => void;
}) {
  const t = useTranslations("onboarding");
  return (
    <div className="max-w-3xl rounded-card border border-border bg-surface p-6 space-y-6">
      <div>
        <h2 className="text-base font-semibold text-foreground">
          {t("importTitle")}
        </h2>
        <p className="text-sm text-muted-foreground mt-1">{t("importDesc")}</p>
      </div>

      {importSuccess && (
        <div className="rounded-lg border border-success/30 bg-success/10 p-4 text-success flex items-center gap-2">
          <CheckCircle2 className="h-5 w-5 shrink-0" />
          <span className="text-sm font-medium">{importSuccess}</span>
        </div>
      )}

      <div className="space-y-2">
        <textarea
          rows={8}
          value={csvContent}
          onChange={(e) => onCsvChange(e.target.value)}
          aria-label={t("csvLabel")}
          placeholder="first_name,last_name,email,tax_id,hire_date,job_title,contract_type,department_name&#10;Maria,Garcia,maria@example.com,12345678Z,2026-03-01,Product Designer,indefinido,Engineering"
          className="w-full rounded-md border border-border bg-background p-3 font-mono text-xs focus:outline-hidden focus:ring-2 focus:ring-primary"
        />
        <p className="text-xs text-muted-foreground">
          {t("csvRequiredHeaders")}{" "}
          <code className="bg-surface px-1 py-0.5 rounded-sm">
            first_name, last_name, email
          </code>
          . {t("csvOptionalHeaders")}{" "}
          <code className="bg-surface px-1 py-0.5 rounded-sm">
            tax_id, iban, hire_date, job_title, contract_type, department_name,
            location_name
          </code>
          . {t("csvFormatHint")}
        </p>
      </div>

      <div className="flex items-center gap-3">
        <Button
          variant="outline"
          disabled={validating || !csvContent.trim()}
          onClick={() => onValidate(true)}
        >
          {t("validateCsv")}
        </Button>
        <Button
          disabled={validating || !csvContent.trim()}
          onClick={() => onValidate(false)}
        >
          {t("applyImport")}
        </Button>
      </div>

      {importReport && (
        <div className="space-y-4 pt-4 border-t border-border">
          <div className="flex items-center gap-4 text-sm">
            <div>
              {t("importTotalRows")}:{" "}
              <span className="font-semibold">{importReport.totalRows}</span>
            </div>
            <div className="text-success font-medium">
              {t("importValidRows")}: {importReport.validRowsCount}
            </div>
            <div className="text-danger font-medium">
              {t("importErrorRows")}: {importReport.errors.length}
            </div>
          </div>

          {importReport.errors.length > 0 && (
            <div className="rounded-md border border-danger/30 bg-danger/10 p-4 space-y-2">
              <h4 className="text-xs font-semibold text-danger flex items-center gap-1.5">
                <AlertTriangle className="h-4 w-4" aria-hidden="true" />
                {t("importErrorsTitle")}
              </h4>
              <ul className="list-disc pl-5 text-xs text-danger space-y-1">
                {importReport.errors.map((err) => (
                  // One error per row and field; the message tells apart
                  // two rules failing on the same cell.
                  <li key={`${err.row}:${err.field}:${err.message}`}>
                    {t("importRow", { row: err.row })}{" "}
                    <span className="font-semibold">{err.field}</span> —{" "}
                    {err.message}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
