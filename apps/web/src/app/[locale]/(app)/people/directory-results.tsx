import Link from "next/link";
import { useTranslations } from "next-intl";
import { ChevronRight } from "lucide-react";
import { Button, DataTable, StatusPill, EmptyState } from "@librehr/ui";
import type { EmployeeListItem } from "@librehr/contracts";
import { DirectoryPagination } from "@/components/directory-pagination";
import { PAGE_SIZE, type DirectoryError } from "./directory-data";

interface DirectoryResultsProps {
  employees: EmployeeListItem[];
  error: DirectoryError | null;
  loading: boolean;
  locale: string;
  page: number;
  total: number;
  onRetry: () => void;
  onPageChange: (page: number) => void;
}

export function DirectoryResults({
  employees,
  error,
  loading,
  locale,
  page,
  total,
  onRetry,
  onPageChange,
}: DirectoryResultsProps) {
  const t = useTranslations("people");
  const tCommon = useTranslations("common");
  const lastPage = Math.max(1, Math.ceil(total / PAGE_SIZE));

  const columns = [
    {
      id: "name",
      header: t("colName"),
      cell: (item: EmployeeListItem) => (
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-full bg-primary/10 text-xs font-semibold text-primary">
            {item.firstName.charAt(0)}
            {item.lastName.charAt(0)}
          </div>
          <div>
            <div className="font-medium text-foreground">
              {item.preferredName
                ? `${item.preferredName} (${item.firstName})`
                : `${item.firstName} ${item.lastName}`}
            </div>
            <div className="text-xs text-muted-foreground">{item.email}</div>
          </div>
        </div>
      ),
    },
    {
      id: "jobTitle",
      header: t("colJobTitle"),
      cell: (item: EmployeeListItem) => (
        <span className="text-muted-foreground">{item.jobTitle ?? "—"}</span>
      ),
    },
    {
      id: "department",
      header: t("colDepartment"),
      cell: (item: EmployeeListItem) => {
        // ORG-007: secondary memberships active today, under the primary.
        const others = item.secondaryMemberships ?? [];
        return (
          <div className="text-muted-foreground">
            <span>{item.departmentName ?? "—"}</span>
            {others.length > 0 && (
              <ul
                aria-label={t("secondaryMemberships")}
                className="mt-1 flex flex-wrap gap-1"
              >
                {others.map((m) => (
                  <li
                    key={`${m.type}:${m.id}`}
                    className="rounded-full bg-surface-raised px-2 py-0.5 text-xs"
                  >
                    {m.allocationPercent === null
                      ? m.name
                      : t("membershipWithAllocation", {
                          name: m.name,
                          percent: m.allocationPercent,
                        })}
                  </li>
                ))}
              </ul>
            )}
          </div>
        );
      },
    },
    {
      id: "location",
      header: t("colLocation"),
      cell: (item: EmployeeListItem) => (
        <span className="text-muted-foreground">
          {item.locationName ?? "—"}
        </span>
      ),
    },
    {
      id: "manager",
      header: t("colManager"),
      cell: (item: EmployeeListItem) => (
        <span className="text-muted-foreground">{item.managerName ?? "—"}</span>
      ),
    },
    {
      id: "status",
      header: t("colStatus"),
      cell: (item: EmployeeListItem) => {
        const statusType =
          item.status === "active"
            ? "active"
            : item.status === "on_leave"
              ? "away"
              : "inactive";
        const label =
          item.status === "active"
            ? t("statusActive")
            : item.status === "on_leave"
              ? t("statusOnLeave")
              : t("statusTerminated");
        return <StatusPill status={statusType} label={label} />;
      },
    },
    {
      id: "actions",
      header: "",
      cell: (item: EmployeeListItem) => (
        <div className="text-right">
          <Link
            href={`/${locale}/people/${item.id}`}
            className="inline-flex items-center gap-1 rounded-input px-2.5 py-1 text-xs font-medium text-primary hover:bg-surface-raised transition-colors"
          >
            <span>{t("view")}</span>
            <ChevronRight className="h-3.5 w-3.5" />
          </Link>
        </div>
      ),
    },
  ];

  return (
    <>
      {/* Directory Table */}
      {loading ? (
        <div className="flex h-48 items-center justify-center rounded-card border border-border bg-surface">
          <span className="text-sm text-muted-foreground">
            {tCommon("loading")}
          </span>
        </div>
      ) : error ? (
        <div
          role="alert"
          className="space-y-3 rounded-card border border-border bg-surface p-6 text-sm"
        >
          <p>{t(error)}</p>
          {error === "signInRequired" ? (
            <Link
              className="text-primary underline"
              href={`/${locale}/sign-in`}
            >
              {t("signIn")}
            </Link>
          ) : (
            <Button variant="outline" onClick={onRetry}>
              {t("retry")}
            </Button>
          )}
        </div>
      ) : employees.length === 0 ? (
        <EmptyState
          title={t("noEmployeesFound")}
          description={t("noEmployeesDescription")}
        />
      ) : (
        <DataTable
          columns={columns}
          data={employees}
          keyExtractor={(item) => item.id}
        />
      )}
      {lastPage > 1 && (
        <DirectoryPagination
          page={page}
          lastPage={lastPage}
          loading={loading}
          range={
            !loading && !error
              ? {
                  first: (page - 1) * PAGE_SIZE + 1,
                  last: (page - 1) * PAGE_SIZE + employees.length,
                  total,
                }
              : null
          }
          onPageChange={onPageChange}
        />
      )}
    </>
  );
}
