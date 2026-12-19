"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { ChevronLeft } from "lucide-react";
import { Button, PageHeader } from "@librehr/ui";
import {
  WorkingTimePolicySettingsSchema,
  type WorkingTimePolicySettings,
} from "@librehr/contracts";
import { apiClient } from "@/lib/api-client";
import { statusOf } from "@/lib/problem";
import { WorkingTimePolicyForm } from "./working-time-policy-form";

/** TIM-005: the organization's working-time limits. Administrators only. */
export default function WorkingTimeSettingsPage() {
  const t = useTranslations("workingTimePolicy");
  const tNav = useTranslations("nav");
  const locale = String(useParams()?.["locale"] ?? "ca");
  const [settings, setSettings] = useState<WorkingTimePolicySettings | null>(
    null,
  );
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<"loadError" | "forbidden" | null>(
    null,
  );
  const [revision, setRevision] = useState(0);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      setSettings(
        WorkingTimePolicySettingsSchema.parse(
          await apiClient.getWorkingTimePolicySettings(),
        ),
      );
      setRevision((value) => value + 1);
    } catch (error) {
      setSettings(null);
      setLoadError(statusOf(error) === 403 ? "forbidden" : "loadError");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="mx-auto max-w-3xl space-y-6">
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
        title={t("title")}
        description={t("description")}
      />
      {loading && (
        <p role="status" className="text-sm text-muted-foreground">
          {t("loading")}
        </p>
      )}
      {loadError && (
        <div className="space-y-3">
          <p role="alert" className="text-sm text-danger">
            {t(loadError)}
          </p>
          {loadError === "loadError" && (
            <Button type="button" variant="outline" onClick={() => void load()}>
              {t("retry")}
            </Button>
          )}
        </div>
      )}
      {settings && (
        <WorkingTimePolicyForm
          key={revision}
          initial={settings}
          onSaved={setSettings}
        />
      )}
    </div>
  );
}
