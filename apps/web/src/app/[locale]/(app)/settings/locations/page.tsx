"use client";

import * as React from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { ChevronLeft } from "lucide-react";
import { PageHeader } from "@librehr/ui";
import type { Location } from "@librehr/contracts";
import { apiClient } from "@/lib/api-client";
import { CreateLocationDialog } from "./create-location-dialog";
import { EditLocationDialog } from "./edit-location-dialog";
import { HolidaysPanel } from "./holidays-panel";
import { LocationsList } from "./locations-list";

export default function LocationsSettingsPage() {
  const params = useParams();
  const locale = (params?.["locale"] as string) ?? "es";
  const t = useTranslations("settings");
  const tNav = useTranslations("nav");

  const [locations, setLocations] = React.useState<Location[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [loadError, setLoadError] = React.useState(false);
  // Manage Location Holidays (LEA-003)
  const [holidayLoc, setHolidayLoc] = React.useState<Location | null>(null);
  const [editLoc, setEditLoc] = React.useState<Location | null>(null);

  const loadLocations = React.useCallback(async () => {
    try {
      setLoading(true);
      setLoadError(false);
      const res = await apiClient.listLocations();
      setLocations(res);
    } catch {
      setLocations([]);
      setLoadError(true);
    } finally {
      setLoading(false);
    }
  }, []);

  React.useEffect(() => {
    loadLocations();
  }, [loadLocations]);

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
        title={t("locationsTitle")}
        description={t("locationsDescription")}
        actions={
          <CreateLocationDialog onCreated={() => void loadLocations()} />
        }
      />

      <LocationsList
        locations={locations}
        loading={loading}
        loadError={loadError}
        onRetry={() => void loadLocations()}
        onManageHolidays={setHolidayLoc}
        onEdit={setEditLoc}
      />

      <EditLocationDialog
        location={editLoc}
        onClose={() => setEditLoc(null)}
        onSaved={() => void loadLocations()}
      />

      <HolidaysPanel
        holidayLoc={holidayLoc}
        locale={locale}
        onClose={() => setHolidayLoc(null)}
      />
    </div>
  );
}
