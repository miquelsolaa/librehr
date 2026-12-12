"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { Edit, Sliders, Tag } from "lucide-react";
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
import type {
  CustomFieldDefinition,
  CustomFieldValue,
} from "@librehr/contracts";
import { apiClient } from "@/lib/api-client";

/** Custom profile fields of one employee (ORG-005): values and "set field". */
export function CustomFieldsCard({
  employeeId,
  customFields,
  allDefinitions,
  onChanged,
}: {
  employeeId: string;
  customFields: CustomFieldValue[];
  allDefinitions: CustomFieldDefinition[];
  onChanged: () => void;
}) {
  const tProfile = useTranslations("people.profile");
  const tCommon = useTranslations("common");
  const [cfModalOpen, setCfModalOpen] = React.useState(false);
  const [selectedFieldDefId, setSelectedFieldDefId] = React.useState("");
  const [fieldValue, setFieldValue] = React.useState("");
  const [cfSubmitting, setCfSubmitting] = React.useState(false);
  const [cfError, setCfError] = React.useState(false);

  const handleSaveCustomField = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedFieldDefId) return;
    setCfSubmitting(true);
    setCfError(false);
    try {
      await apiClient.setEmployeeCustomField(employeeId, {
        fieldDefinitionId: selectedFieldDefId,
        value: fieldValue || null,
      });
      setFieldValue("");
      setSelectedFieldDefId("");
      setCfModalOpen(false);
      onChanged();
    } catch {
      setCfError(true);
    } finally {
      setCfSubmitting(false);
    }
  };

  return (
    <div className="rounded-card border border-border bg-surface p-6 space-y-4">
      <div className="flex items-center justify-between border-b border-border pb-3">
        <div className="flex items-center gap-2">
          <Sliders className="h-5 w-5 text-primary" />
          <h2 className="text-base font-semibold text-foreground">
            {tProfile("customFieldsTitle")}
          </h2>
        </div>

        {allDefinitions.length > 0 && (
          <Dialog open={cfModalOpen} onOpenChange={setCfModalOpen}>
            <DialogTrigger asChild>
              <Button size="sm" variant="outline" className="gap-1.5 text-xs">
                <Edit className="h-3.5 w-3.5" />
                <span>{tProfile("setField")}</span>
              </Button>
            </DialogTrigger>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>{tProfile("setFieldTitle")}</DialogTitle>
                <DialogDescription>
                  {tProfile("setFieldDescription")}
                </DialogDescription>
              </DialogHeader>

              <form onSubmit={handleSaveCustomField} className="space-y-4">
                <div className="space-y-1.5">
                  <label
                    htmlFor="cf-select-def"
                    className="text-xs font-medium text-foreground"
                  >
                    {tProfile("fieldDefinition")}
                  </label>
                  <select
                    id="cf-select-def"
                    required
                    className="flex h-10 w-full rounded-input border border-border bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-focus-ring"
                    value={selectedFieldDefId}
                    onChange={(e) => {
                      setSelectedFieldDefId(e.target.value);
                      const existing = customFields.find(
                        (cf) => cf.fieldDefinitionId === e.target.value,
                      );
                      setFieldValue(existing?.value ?? "");
                    }}
                  >
                    <option value="">{tProfile("selectField")}</option>
                    {allDefinitions.map((def) => (
                      <option key={def.id} value={def.id}>
                        {def.name} ({def.code})
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1.5">
                  <label
                    htmlFor="cf-val-input"
                    className="text-xs font-medium text-foreground"
                  >
                    {tProfile("fieldValue")}
                  </label>
                  <Input
                    id="cf-val-input"
                    placeholder={tProfile("fieldValuePlaceholder")}
                    value={fieldValue}
                    onChange={(e) => setFieldValue(e.target.value)}
                  />
                </div>

                {cfError && (
                  <p role="alert" className="text-sm text-danger">
                    {tProfile("fieldSaveError")}
                  </p>
                )}
                <DialogFooter>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => setCfModalOpen(false)}
                  >
                    {tCommon("cancel")}
                  </Button>
                  <Button
                    type="submit"
                    disabled={cfSubmitting || !selectedFieldDefId}
                  >
                    {cfSubmitting ? tCommon("loading") : tProfile("saveValue")}
                  </Button>
                </DialogFooter>
              </form>
            </DialogContent>
          </Dialog>
        )}
      </div>

      <div className="space-y-3">
        {customFields.length === 0 ? (
          <p className="text-xs text-muted-foreground py-2">
            {tProfile("noCustomFields")}
          </p>
        ) : (
          customFields.map((cf) => (
            <div
              key={cf.id}
              className="flex items-center justify-between rounded-md border border-border p-3 bg-surface-raised"
            >
              <div>
                <span className="text-xs text-muted-foreground block font-mono">
                  {cf.fieldName ?? cf.fieldCode}
                </span>
                <span className="text-sm font-medium text-foreground">
                  {cf.value ?? "—"}
                </span>
              </div>
              <Tag className="h-4 w-4 text-muted-foreground" />
            </div>
          ))
        )}
      </div>
    </div>
  );
}
