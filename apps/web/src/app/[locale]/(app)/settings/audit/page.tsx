"use client";

import { useTranslations } from "next-intl";
import { PageHeader } from "@librehr/ui";
import { AuditLogExport } from "@/components/audit-log-export";

export default function AuditLogSettingsPage() {
  const t = useTranslations("auditExport");

  return (
    <div className="space-y-6">
      <PageHeader title={t("title")} description={t("description")} />
      <AuditLogExport />
    </div>
  );
}
