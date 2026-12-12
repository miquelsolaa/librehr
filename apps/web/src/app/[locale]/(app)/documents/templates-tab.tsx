"use client";

import { useTranslations } from "next-intl";
import { FileSignature, Plus, Trash2, Wand2 } from "lucide-react";
import { Button, ConfirmDialog } from "@librehr/ui";
import { GenerateDialog } from "./generate-dialog";
import { TemplateDialog } from "./template-dialog";
import { useCategoryLabel } from "./use-category-label";
import type { TemplatesState } from "./use-templates";

/** Templates tab (DOC-007): the template cards and their dialogs. */
export function TemplatesTab({ tpl }: { tpl: TemplatesState }) {
  const t = useTranslations("documents");
  const categoryLabel = useCategoryLabel();
  const {
    templates,
    templatesLoading,
    templateLoadError,
    fetchTemplates,
    setIsNewTemplateOpen,
    setNewTemplateName,
    setNewTemplateCategory,
    setNewTemplateContent,
    setIsGeneratingOpen,
    setSelectedTemplate,
    setRenderedPreview,
    pendingTemplateDelete,
    setPendingTemplateDelete,
    handleDeleteTemplate,
  } = tpl;

  return (
    <>
      <div className="space-y-6">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-base font-semibold text-foreground">
              {t("templatesListTitle")}
            </h2>
            <p className="text-xs text-muted-foreground">
              {t("templatesListSubtitle")}
            </p>
          </div>
          <Button
            size="sm"
            onClick={() => setIsNewTemplateOpen(true)}
            className="flex items-center gap-1.5"
          >
            <Plus className="h-4 w-4" />
            {t("newTemplateButton")}
          </Button>
        </div>

        {templatesLoading ? (
          <div className="py-12 text-center text-sm text-muted-foreground">
            {t("loadingTemplates")}
          </div>
        ) : templateLoadError ? (
          <div role="alert" className="space-y-3 p-8 text-center text-sm">
            <p>{t("templatesLoadError")}</p>
            <Button variant="outline" onClick={() => void fetchTemplates()}>
              {t("retry")}
            </Button>
          </div>
        ) : templates.length === 0 ? (
          <div className="rounded-card border border-dashed border-border p-12 text-center space-y-3">
            <FileSignature className="mx-auto h-10 w-10 text-muted-foreground/60" />
            <h3 className="text-sm font-semibold text-foreground">
              {t("noTemplatesTitle")}
            </h3>
            <p className="text-xs text-muted-foreground max-w-sm mx-auto">
              {t("noTemplatesDescription")}
            </p>
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setNewTemplateName(t("sampleTemplateName"));
                setNewTemplateCategory("certificates");
                // Merge tags are passed as arguments so the ICU parser leaves them intact.
                setNewTemplateContent(
                  t("sampleTemplateContent", {
                    name: "{{employee.name}}",
                    dni: "{{employee.dni}}",
                    org: "{{organization.name}}",
                    jobTitle: "{{employee.job_title}}",
                    department: "{{employee.department}}",
                    hireDate: "{{employee.hire_date}}",
                    currentDate: "{{current_date}}",
                  }),
                );
                setIsNewTemplateOpen(true);
              }}
            >
              {t("loadSampleTemplate")}
            </Button>
          </div>
        ) : (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {templates.map((tpl) => (
              <div
                key={tpl.id}
                className="rounded-card border border-border bg-surface p-5 flex flex-col justify-between space-y-4 hover:border-primary/40 transition-colors"
              >
                <div className="space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <h3 className="font-semibold text-foreground text-sm line-clamp-1">
                      {tpl.name}
                    </h3>
                    <span className="rounded-full bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary shrink-0 uppercase tracking-wider">
                      {categoryLabel(tpl.category)}
                    </span>
                  </div>
                  {tpl.description && (
                    <p className="text-xs text-muted-foreground line-clamp-2">
                      {tpl.description}
                    </p>
                  )}
                  <pre className="rounded-sm bg-background p-2 font-mono text-xs text-muted-foreground max-h-24 overflow-hidden border border-border/50">
                    {tpl.content}
                  </pre>
                </div>

                <div className="flex items-center justify-between pt-2 border-t border-border">
                  <Button
                    size="sm"
                    onClick={() => {
                      setSelectedTemplate(tpl);
                      setRenderedPreview(null);
                      setIsGeneratingOpen(true);
                    }}
                    className="flex items-center gap-1.5 text-xs h-8"
                  >
                    <Wand2 className="h-3.5 w-3.5" />
                    {t("generateFromTemplate")}
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => setPendingTemplateDelete(tpl)}
                    className="h-8 text-danger hover:bg-danger/10 border-danger/20 p-2"
                    title={t("deleteTemplate")}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}

        <TemplateDialog tpl={tpl} />

        <GenerateDialog tpl={tpl} />
      </div>
      <ConfirmDialog
        open={pendingTemplateDelete !== null}
        onOpenChange={(open) => {
          if (!open) setPendingTemplateDelete(null);
        }}
        title={t("deleteTemplateConfirm")}
        description={pendingTemplateDelete?.name ?? ""}
        onConfirm={() => {
          if (pendingTemplateDelete)
            void handleDeleteTemplate(pendingTemplateDelete.id);
        }}
      />
    </>
  );
}
