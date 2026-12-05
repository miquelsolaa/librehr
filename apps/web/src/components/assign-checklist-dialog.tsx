"use client";

import { useId, useState, type FormEvent } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import type { ChecklistTemplate } from "@librehr/contracts";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  Input,
} from "@librehr/ui";
import { getApiClient } from "@/lib/api-client";

export function AssignChecklistDialog({
  employeeId,
  locale,
}: {
  employeeId: string;
  locale: string;
}) {
  const t = useTranslations("onboarding.assignment");
  const common = useTranslations("common");
  const formId = useId();
  const [open, setOpen] = useState(false);
  const [templates, setTemplates] = useState<ChecklistTemplate[] | null>(null);
  const [templateId, setTemplateId] = useState("");
  const [baseDate, setBaseDate] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<"loadError" | "saveError" | null>(null);
  const [assigned, setAssigned] = useState(false);

  async function loadTemplates() {
    setError(null);
    setTemplates(null);
    try {
      setTemplates(await getApiClient().listChecklistTemplates());
    } catch {
      setError("loadError");
    }
  }

  function changeOpen(nextOpen: boolean) {
    if (saving) return;
    if (nextOpen) {
      setTemplateId("");
      setBaseDate("");
      setAssigned(false);
      void loadTemplates();
    }
    setOpen(nextOpen);
  }

  async function assign(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || !templateId || !baseDate) return;
    setSaving(true);
    setError(null);
    try {
      await getApiClient().instantiateChecklist({
        templateId,
        employeeId,
        baseDate,
      });
      setAssigned(true);
    } catch {
      setError("saveError");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogTrigger asChild>
        <Button variant="outline">{t("title")}</Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("title")}</DialogTitle>
          <DialogDescription>{t("description")}</DialogDescription>
        </DialogHeader>
        {assigned ? (
          <div className="space-y-3">
            <p role="status">{t("success")}</p>
            <Link
              className="text-primary underline underline-offset-4"
              href={`/${locale}/onboarding`}
            >
              {t("view")}
            </Link>
          </div>
        ) : error === "loadError" ? (
          <div className="space-y-3">
            <p role="alert" className="text-danger">
              {t("loadError")}
            </p>
            <Button
              type="button"
              variant="outline"
              onClick={() => void loadTemplates()}
            >
              {t("retry")}
            </Button>
          </div>
        ) : templates === null ? (
          <p role="status">{common("loading")}</p>
        ) : templates.length === 0 ? (
          <p>{t("empty")}</p>
        ) : (
          <form onSubmit={assign} className="space-y-4">
            <div className="space-y-1">
              <label
                className="text-sm font-medium"
                htmlFor={`${formId}-template`}
              >
                {t("template")}
              </label>
              <select
                id={`${formId}-template`}
                required
                disabled={saving}
                value={templateId}
                onChange={(event) => setTemplateId(event.target.value)}
                className="flex h-10 w-full rounded-input border border-border bg-background px-3 text-sm focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-focus-ring"
              >
                <option value="">{t("choose")}</option>
                {templates.map((template) => (
                  <option key={template.id} value={template.id}>
                    {t(template.type, { name: template.name })}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1">
              <label className="text-sm font-medium" htmlFor={`${formId}-date`}>
                {t("baseDate")}
              </label>
              <Input
                id={`${formId}-date`}
                type="date"
                required
                disabled={saving}
                value={baseDate}
                onChange={(event) => setBaseDate(event.target.value)}
              />
            </div>
            {error === "saveError" && (
              <p role="alert" className="text-danger">
                {t("saveError")}
              </p>
            )}
            <DialogFooter>
              <Button
                type="submit"
                disabled={saving || !templateId || !baseDate}
              >
                {saving ? common("loading") : t("submit")}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
