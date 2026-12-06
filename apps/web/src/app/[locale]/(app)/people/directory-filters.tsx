import { useTranslations } from "next-intl";
import { Search } from "lucide-react";
import { Input } from "@librehr/ui";
import type { Department, EmployeeStatus, OrgGroup } from "@librehr/contracts";

const GROUP_LABELS = {
  project: "projects",
  area: "areas",
  team: "teams",
} as const;

export interface DirectoryFilterValues {
  search: string;
  departmentId: string;
  groupId: string;
  primaryOnly: boolean;
  status: EmployeeStatus | "";
}

interface DirectoryFiltersProps {
  values: DirectoryFilterValues;
  departments: Department[];
  groups: OrgGroup[];
  onChange: (values: DirectoryFilterValues) => void;
}

export function DirectoryFilters({
  values,
  departments,
  groups,
  onChange,
}: DirectoryFiltersProps) {
  const t = useTranslations("people");

  return (
    <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
      <div className="relative flex-1">
        <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          placeholder={t("searchPlaceholder")}
          aria-label={t("searchPlaceholder")}
          value={values.search}
          onChange={(e) => onChange({ ...values, search: e.target.value })}
          className="pl-9"
        />
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <select
          className="h-10 rounded-input border border-border bg-background px-3 text-sm text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-focus-ring"
          value={values.departmentId}
          onChange={(e) =>
            onChange({ ...values, departmentId: e.target.value })
          }
          aria-label={t("allDepartments")}
        >
          <option value="">{t("allDepartments")}</option>
          {departments.map((d) => (
            <option key={d.id} value={d.id}>
              {d.name}
            </option>
          ))}
        </select>

        {values.departmentId && (
          <label className="flex items-center gap-2 text-sm text-foreground">
            <input
              type="checkbox"
              checked={values.primaryOnly}
              onChange={(e) =>
                onChange({ ...values, primaryOnly: e.target.checked })
              }
            />
            {t("primaryOnly")}
          </label>
        )}

        <select
          className="h-10 rounded-input border border-border bg-background px-3 text-sm text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-focus-ring"
          value={values.groupId}
          onChange={(e) => onChange({ ...values, groupId: e.target.value })}
          aria-label={t("allGroups")}
        >
          <option value="">{t("allGroups")}</option>
          {(["project", "area", "team"] as const).map((kind) => {
            const ofKind = groups.filter((g) => g.kind === kind);
            return ofKind.length === 0 ? null : (
              <optgroup key={kind} label={t(GROUP_LABELS[kind])}>
                {ofKind.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name}
                  </option>
                ))}
              </optgroup>
            );
          })}
        </select>

        <select
          className="h-10 rounded-input border border-border bg-background px-3 text-sm text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-focus-ring"
          value={values.status}
          onChange={(e) =>
            onChange({
              ...values,
              status: e.target.value as DirectoryFilterValues["status"],
            })
          }
          aria-label={t("allStatuses")}
        >
          <option value="">{t("allStatuses")}</option>
          <option value="active">{t("statusActive")}</option>
          <option value="on_leave">{t("statusOnLeave")}</option>
          <option value="terminated">{t("statusTerminated")}</option>
        </select>
      </div>
    </div>
  );
}
