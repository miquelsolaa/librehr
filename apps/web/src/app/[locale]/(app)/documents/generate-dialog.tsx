"use client";

import { useTranslations } from "next-intl";
import { Wand2 } from "lucide-react";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@librehr/ui";
import { EmployeePicker } from "@/components/employee-picker";
import type { TemplatesState } from "./use-templates";

/** Merges a template with one employee's data, optionally saving it. */
export function GenerateDialog({ tpl }: { tpl: TemplatesState }) {
  const t = useTranslations("documents");
  const {
    isGeneratingOpen,
    selectedTemplate,
    closeGenerateDialog,
    employeeDirectory,
    selectedEmployeeId,
    selectEmployee,
    saveAsDoc,
    setSaveAsDoc,
    renderedPreview,
    isTemplateSubmitting,
    handleRenderPreview,
  } = tpl;

  return (
    <Dialog
      open={isGeneratingOpen && selectedTemplate !== null}
      onOpenChange={(open) => {
        if (!open) closeGenerateDialog();
      }}
    >
      {selectedTemplate && (
        <DialogContent size="panel" className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Wand2 className="h-5 w-5 text-primary" aria-hidden="true" />
              {t("generateModalTitle")}: {selectedTemplate.name}
            </DialogTitle>
            <DialogDescription>{t("generateModalSubtitle")}</DialogDescription>
          </DialogHeader>

          <div className="space-y-4">
            <EmployeePicker
              id="generate"
              directory={employeeDirectory}
              value={selectedEmployeeId}
              onChange={selectEmployee}
              searchLabel={t("searchEmployee")}
              selectLabel={t("selectEmployee")}
              truncatedHint={(shown, total) =>
                t("employeesTruncated", { shown, total })
              }
              optionLabel={(emp) =>
                `${emp.firstName} ${emp.lastName} — ${
                  emp.jobTitle ?? emp.departmentName ?? emp.email
                }`
              }
              required
              labelClassName="block text-xs font-medium text-foreground mb-1"
              fieldClassName=""
              selectClassName="w-full rounded-input border border-border bg-surface px-3 py-2 text-sm text-foreground focus:ring-1 focus:ring-primary"
            />
            {employeeDirectory.failed && (
              <div role="alert" className="space-y-2 text-sm">
                <p>{t("employeesLoadError")}</p>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={employeeDirectory.reload}
                >
                  {t("retry")}
                </Button>
              </div>
            )}

            <div className="flex items-center justify-between rounded-input border border-border bg-surface p-3">
              <div>
                <label
                  htmlFor="generate-save"
                  className="block text-xs font-medium text-foreground"
                >
                  {t("saveAsDocumentCheckbox")}
                </label>
                <div
                  id="generate-save-hint"
                  className="text-xs text-muted-foreground"
                >
                  {t("saveAsDocumentHint")}
                </div>
              </div>
              <input
                id="generate-save"
                type="checkbox"
                aria-describedby="generate-save-hint"
                checked={saveAsDoc}
                onChange={(e) => setSaveAsDoc(e.target.checked)}
                className="h-4 w-4 rounded-sm border-border text-primary focus:ring-primary cursor-pointer"
              />
            </div>

            {/* Rendered Preview Box */}
            <div>
              <div className="flex items-center justify-between mb-1">
                <span className="block text-xs font-medium text-foreground">
                  {t("renderedPreview")}
                </span>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={handleRenderPreview}
                  isLoading={isTemplateSubmitting}
                  className="h-7 text-xs"
                >
                  {t("previewMergeButton")}
                </Button>
              </div>
              <div className="rounded-input border border-border bg-surface p-4 font-mono text-xs text-foreground max-h-56 overflow-y-auto whitespace-pre-wrap select-all">
                {renderedPreview ?? t("previewPlaceholder")}
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-border">
              <Button
                type="button"
                variant="outline"
                onClick={closeGenerateDialog}
              >
                {t("close")}
              </Button>
              <Button
                type="button"
                onClick={handleRenderPreview}
                isLoading={isTemplateSubmitting}
              >
                {saveAsDoc
                  ? t("generateAndSaveButton")
                  : t("generatePreviewButton")}
              </Button>
            </div>
          </div>
        </DialogContent>
      )}
    </Dialog>
  );
}
