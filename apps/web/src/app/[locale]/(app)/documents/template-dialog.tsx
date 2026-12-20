"use client";

import { useTranslations } from "next-intl";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@librehr/ui";
import type { TemplatesState } from "./use-templates";

/** "New template" form with the merge-field cheat sheet. */
export function TemplateDialog({ tpl }: { tpl: TemplatesState }) {
  const t = useTranslations("documents");
  const {
    isNewTemplateOpen,
    setIsNewTemplateOpen,
    isTemplateSubmitting,
    newTemplateName,
    setNewTemplateName,
    newTemplateCategory,
    setNewTemplateCategory,
    newTemplateContent,
    setNewTemplateContent,
    handleCreateTemplate,
  } = tpl;

  return (
    <Dialog
      open={isNewTemplateOpen}
      onOpenChange={(open) => {
        if (!open && !isTemplateSubmitting) setIsNewTemplateOpen(false);
      }}
    >
      <DialogContent size="panel" className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{t("createNewTemplateTitle")}</DialogTitle>
          <DialogDescription>
            {t("createNewTemplateSubtitle")}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleCreateTemplate} className="space-y-4">
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label
                htmlFor="template-name"
                className="block text-xs font-medium text-foreground mb-1"
              >
                {t("templateNameLabel")} *
              </label>
              <input
                id="template-name"
                type="text"
                required
                value={newTemplateName}
                onChange={(e) => setNewTemplateName(e.target.value)}
                placeholder={t("templateNamePlaceholder")}
                className="w-full rounded-input border border-border bg-surface px-3 py-2 text-sm text-foreground focus:ring-1 focus:ring-primary"
              />
            </div>
            <div>
              <label
                htmlFor="template-category"
                className="block text-xs font-medium text-foreground mb-1"
              >
                {t("category")} *
              </label>
              <select
                id="template-category"
                value={newTemplateCategory}
                onChange={(e) => setNewTemplateCategory(e.target.value)}
                className="w-full rounded-input border border-border bg-surface px-3 py-2 text-sm text-foreground focus:ring-1 focus:ring-primary"
              >
                <option value="contracts">{t("categoryContracts")}</option>
                <option value="certificates">
                  {t("categoryCertificates")}
                </option>
                <option value="company_policies">
                  {t("categoryPolicies")}
                </option>
                <option value="other">{t("categoryOther")}</option>
              </select>
            </div>
          </div>

          <div>
            <div className="flex items-center justify-between mb-1">
              <label
                htmlFor="template-content"
                className="block text-xs font-medium text-foreground"
              >
                {t("templateContentMarkdown")} *
              </label>
              <span
                id="template-content-hint"
                className="text-xs text-muted-foreground"
              >
                {t("markdownHint")}
              </span>
            </div>
            <textarea
              id="template-content"
              aria-describedby="template-content-hint"
              required
              rows={8}
              value={newTemplateContent}
              onChange={(e) => setNewTemplateContent(e.target.value)}
              placeholder={t("templateContentPlaceholder", {
                name: "{{employee.name}}",
                org: "{{organization.name}}",
              })}
              className="w-full rounded-input border border-border bg-surface p-3 font-mono text-xs text-foreground focus:ring-1 focus:ring-primary"
            />
          </div>

          {/* Cheat sheet of merge fields */}
          <div className="rounded-input border border-border bg-surface p-3 text-xs space-y-1.5">
            <div className="font-semibold text-foreground text-xs uppercase tracking-wider">
              {t("availableMergeFields")}
            </div>
            <div className="flex flex-wrap gap-1.5 font-mono text-xs text-primary">
              {[
                "{{employee.name}}",
                "{{employee.dni}}",
                "{{employee.job_title}}",
                "{{employee.department}}",
                "{{employee.hire_date}}",
                "{{employee.email}}",
                "{{organization.name}}",
                "{{current_date}}",
              ].map((tag) => (
                <button
                  key={tag}
                  type="button"
                  onClick={() =>
                    setNewTemplateContent((prev) => `${prev} ${tag}`)
                  }
                  className="rounded-sm bg-background px-1.5 py-0.5 border border-border hover:border-primary/50 cursor-pointer"
                >
                  {tag}
                </button>
              ))}
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => setIsNewTemplateOpen(false)}
              disabled={isTemplateSubmitting}
            >
              {t("cancel")}
            </Button>
            <Button type="submit" isLoading={isTemplateSubmitting}>
              {t("saveTemplateButton")}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
