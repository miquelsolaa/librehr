"use client";

import * as React from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { ChevronLeft } from "lucide-react";
import { PageHeader } from "@librehr/ui";
import { apiClient } from "../../../../../lib/api-client.js";
import type { CustomFieldDefinition } from "@librehr/contracts";
import { CreateCustomFieldDialog } from "./create-custom-field-dialog";
import { CustomFieldList } from "./custom-field-list";

export default function CustomFieldsSettingsPage() {
  const params = useParams();
  const locale = (params?.["locale"] as string) ?? "es";
  const t = useTranslations("settings");
  const tNav = useTranslations("nav");

  const [definitions, setDefinitions] = React.useState<CustomFieldDefinition[]>(
    [],
  );
  const [loading, setLoading] = React.useState(true);
  const [loadError, setLoadError] = React.useState(false);
  const [actionError, setActionError] = React.useState(false);
  const [createOpen, setCreateOpen] = React.useState(false);

  const loadDefinitions = React.useCallback(async () => {
    try {
      setLoading(true);
      setLoadError(false);
      const res = await apiClient.listCustomFields();
      setDefinitions(res);
    } catch {
      setDefinitions([]);
      setLoadError(true);
    } finally {
      setLoading(false);
    }
  }, []);

  React.useEffect(() => {
    loadDefinitions();
  }, [loadDefinitions]);

  const handleDelete = async (id: string) => {
    setActionError(false);
    try {
      await apiClient.deleteCustomField(id);
      loadDefinitions();
    } catch {
      setActionError(true);
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        breadcrumb={
          <Link
            href={`/${locale}/settings`}
            className="inline-flex items-center gap-1 rounded-input text-muted-foreground hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-focus-ring"
          >
            <ChevronLeft className="h-4 w-4" aria-hidden="true" />
            {tNav("settings")}
          </Link>
        }
        title={t("customFieldsTitle")}
        description={t("customFieldsDescription")}
        actions={
          <CreateCustomFieldDialog
            open={createOpen}
            onOpenChange={setCreateOpen}
            actionError={actionError}
            onActionError={setActionError}
            onCreate={async (input) => {
              await apiClient.createCustomField(input);
              loadDefinitions();
            }}
          />
        }
      />

      {actionError && !createOpen && (
        <p role="alert" className="text-sm text-danger">
          {t("actionError")}
        </p>
      )}
      <CustomFieldList
        definitions={definitions}
        loading={loading}
        loadError={loadError}
        onRetry={() => void loadDefinitions()}
        onDelete={(id) => void handleDelete(id)}
      />
    </div>
  );
}
