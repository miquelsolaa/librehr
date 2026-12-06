import * as React from "react";
import { useTranslations } from "next-intl";
import { Button, Input } from "@librehr/ui";
import type { Department, EmployeeListItem } from "@librehr/contracts";
import { apiClient } from "@/lib/api-client";

const SELECT_CLASS =
  "flex h-10 w-full rounded-input border border-border bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-focus-ring";
const LABEL_CLASS = "block space-y-1.5 text-xs font-medium text-foreground";

export interface TeamDetails {
  departmentId: string;
  leadEmployeeId: string;
}

export function TeamGroupFields({
  value,
  onChange,
}: {
  value: TeamDetails;
  onChange: (value: TeamDetails) => void;
}) {
  const t = useTranslations("orgGroups");
  const [departments, setDepartments] = React.useState<Department[]>([]);
  const [employees, setEmployees] = React.useState<EmployeeListItem[]>([]);
  const [search, setSearch] = React.useState("");
  const [selectedLead, setSelectedLead] = React.useState<{
    id: string;
    firstName: string;
    lastName: string;
  } | null>(null);
  const [departmentError, setDepartmentError] = React.useState(false);
  const [employeeError, setEmployeeError] = React.useState(false);
  const [attempt, retry] = React.useReducer((n: number) => n + 1, 0);

  React.useEffect(() => {
    let current = true;
    setDepartmentError(false);
    void apiClient.listDepartments().then(
      (rows) => {
        if (current) setDepartments(rows);
      },
      () => {
        if (current) setDepartmentError(true);
      },
    );
    return () => {
      current = false;
    };
  }, [attempt]);

  React.useEffect(() => {
    let current = true;
    setEmployeeError(false);
    // Keep the directory paginated even when an organization has many employees.
    const timer = window.setTimeout(
      () => {
        void apiClient
          .listEmployees({
            page: 1,
            pageSize: 20,
            search: search.trim() || undefined,
          })
          .then(
            ({ items }) => {
              if (current) setEmployees(items);
            },
            () => {
              if (current) setEmployeeError(true);
            },
          );
      },
      search ? 250 : 0,
    );
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [attempt, search]);

  const { departmentId, leadEmployeeId } = value;
  const leadInResults = employees.find(
    (employee) => employee.id === leadEmployeeId,
  );
  React.useEffect(() => {
    if (!leadEmployeeId || leadInResults) return;
    let current = true;
    void apiClient.getEmployee(leadEmployeeId).then(
      (employee) => {
        if (current) setSelectedLead(employee);
      },
      () => {
        if (current) setSelectedLead(null);
      },
    );
    return () => {
      current = false;
    };
  }, [leadEmployeeId, leadInResults]);

  return (
    <>
      <label className={LABEL_CLASS}>
        {t("teamDepartment")}
        <select
          className={SELECT_CLASS}
          value={departmentId}
          onChange={(event) =>
            onChange({ ...value, departmentId: event.target.value })
          }
        >
          <option value="">{t("noTeamDepartment")}</option>
          {departmentId &&
            !departments.some(
              (department) => department.id === departmentId,
            ) && (
              <option value={departmentId}>{t("selectedDepartment")}</option>
            )}
          {departments.map((department) => (
            <option key={department.id} value={department.id}>
              {department.name}
            </option>
          ))}
        </select>
      </label>
      <label className={LABEL_CLASS}>
        {t("searchTeamLead")}
        <Input
          type="search"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          onKeyDown={(event) => {
            // Search is live. Leave IME confirmation to the browser.
            if (
              event.key === "Enter" &&
              !event.nativeEvent.isComposing &&
              event.nativeEvent.keyCode !== 229
            ) {
              event.preventDefault();
            }
          }}
        />
      </label>
      <label className={LABEL_CLASS}>
        {t("teamLead")}
        <select
          className={SELECT_CLASS}
          value={leadEmployeeId}
          onChange={(event) =>
            onChange({ ...value, leadEmployeeId: event.target.value })
          }
        >
          <option value="">{t("noTeamLead")}</option>
          {leadEmployeeId && !leadInResults && (
            <option value={leadEmployeeId}>
              {selectedLead?.id === leadEmployeeId
                ? `${selectedLead.firstName} ${selectedLead.lastName}`
                : t("selectedLead")}
            </option>
          )}
          {employees.map((employee) => (
            <option key={employee.id} value={employee.id}>
              {employee.firstName} {employee.lastName}
            </option>
          ))}
        </select>
      </label>
      {(departmentError || employeeError) && (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-2 text-sm text-danger"
        >
          <span>{t("teamOptionsError")}</span>
          <Button type="button" variant="outline" onClick={retry}>
            {t("retry")}
          </Button>
        </div>
      )}
    </>
  );
}
