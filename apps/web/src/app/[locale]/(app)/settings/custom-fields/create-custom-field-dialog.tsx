// "Add custom field" dialog with its own form state; the page owns the list.
"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { Plus } from "lucide-react";
import {
  Button,
  Input,
  Dialog,
  DialogTrigger,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@librehr/ui";
import type {
  CreateCustomFieldDefinition,
  CustomFieldType,
  CustomFieldVisibility,
} from "@librehr/contracts";
import { NativeSelect } from "@/components/native-select";
import { useCustomFieldLabels } from "./custom-field-labels";

export function CreateCustomFieldDialog({
  open,
  onOpenChange,
  actionError,
  onActionError,
  onCreate,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  actionError: boolean;
  onActionError: (failed: boolean) => void;
  onCreate: (input: CreateCustomFieldDefinition) => Promise<void>;
}) {
  const tCommon = useTranslations("common");
  const t = useTranslations("settings");
  const { typeLabel, visibilityLabel } = useCustomFieldLabels();

  const [name, setName] = React.useState("");
  const [code, setCode] = React.useState("");
  const [fieldType, setFieldType] = React.useState<CustomFieldType>("text");
  const [optionsStr, setOptionsStr] = React.useState("");
  const [required, setRequired] = React.useState(false);
  const [visibility, setVisibility] =
    React.useState<CustomFieldVisibility>("employee");
  const [submitting, setSubmitting] = React.useState(false);

  const handleNameChange = (val: string) => {
    setName(val);
    if (!code || code === name.toLowerCase().replace(/[^a-z0-9]/g, "_")) {
      setCode(val.toLowerCase().replace(/[^a-z0-9]/g, "_"));
    }
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    onActionError(false);
    try {
      const options =
        fieldType === "select"
          ? optionsStr
              .split(",")
              .map((s) => s.trim())
              .filter(Boolean)
          : undefined;

      await onCreate({
        name,
        code,
        fieldType,
        options,
        required,
        visibility,
      });

      setName("");
      setCode("");
      setFieldType("text");
      setOptionsStr("");
      setRequired(false);
      setVisibility("employee");
      onOpenChange(false);
    } catch {
      onActionError(true);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogTrigger asChild>
        <Button className="gap-2">
          <Plus className="h-4 w-4" />
          <span>{t("customFieldAdd")}</span>
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("customFieldAddTitle")}</DialogTitle>
          <DialogDescription>
            {t("customFieldAddDescription")}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleCreate} className="space-y-4">
          {actionError && (
            <p role="alert" className="text-sm text-danger">
              {t("actionError")}
            </p>
          )}
          <div className="space-y-1.5">
            <label
              htmlFor="cf-name"
              className="text-xs font-medium text-foreground"
            >
              {t("customFieldName")}
            </label>
            <Input
              id="cf-name"
              required
              placeholder={t("customFieldNamePlaceholder")}
              value={name}
              onChange={(e) => handleNameChange(e.target.value)}
            />
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="cf-code"
              className="text-xs font-medium text-foreground"
            >
              {t("customFieldCode")}
            </label>
            <Input
              id="cf-code"
              required
              placeholder={t("customFieldCodePlaceholder")}
              value={code}
              onChange={(e) => setCode(e.target.value)}
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <label
                htmlFor="cf-type"
                className="text-xs font-medium text-foreground"
              >
                {t("customFieldType")}
              </label>
              <NativeSelect
                id="cf-type"
                value={fieldType}
                onChange={(e) =>
                  setFieldType(e.target.value as CustomFieldType)
                }
              >
                <option value="text">{typeLabel("text")}</option>
                <option value="number">{typeLabel("number")}</option>
                <option value="date">{typeLabel("date")}</option>
                <option value="select">{typeLabel("select")}</option>
              </NativeSelect>
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="cf-visibility"
                className="text-xs font-medium text-foreground"
              >
                {t("customFieldVisibility")}
              </label>
              <NativeSelect
                id="cf-visibility"
                value={visibility}
                onChange={(e) =>
                  setVisibility(e.target.value as CustomFieldVisibility)
                }
              >
                <option value="employee">{visibilityLabel("employee")}</option>
                <option value="manager">{visibilityLabel("manager")}</option>
                <option value="hr">{visibilityLabel("hr")}</option>
                <option value="admin">{visibilityLabel("admin")}</option>
                <option value="public">{visibilityLabel("public")}</option>
              </NativeSelect>
            </div>
          </div>

          {fieldType === "select" && (
            <div className="space-y-1.5">
              <label
                htmlFor="cf-options"
                className="text-xs font-medium text-foreground"
              >
                {t("customFieldOptions")}
              </label>
              <Input
                id="cf-options"
                required
                placeholder={t("customFieldOptionsPlaceholder")}
                value={optionsStr}
                onChange={(e) => setOptionsStr(e.target.value)}
              />
            </div>
          )}

          <div className="flex items-center gap-2 pt-1">
            <input
              id="cf-required"
              type="checkbox"
              checked={required}
              onChange={(e) => setRequired(e.target.checked)}
              className="h-4 w-4 rounded-sm border-border text-primary focus:ring-primary"
            />
            <label
              htmlFor="cf-required"
              className="text-xs text-foreground cursor-pointer select-none"
            >
              {t("customFieldRequired")}
            </label>
          </div>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
            >
              {tCommon("cancel")}
            </Button>
            <Button type="submit" disabled={submitting}>
              {submitting ? tCommon("loading") : t("customFieldCreate")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
