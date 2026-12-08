"use client";

import * as React from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { PageHeader } from "@librehr/ui";
import type {
  EmployeeListItem,
  Department,
  OrgGroup,
} from "@librehr/contracts";
import { getApiClient } from "@/lib/api-client";
import { getStoredSession } from "@/lib/auth";
import {
  DirectoryFilters,
  type DirectoryFilterValues,
} from "./directory-filters";
import { DirectoryExportButton } from "./directory-export";
import { DirectoryResults } from "./directory-results";
import { InviteEmployeeDialog } from "./invite-employee-dialog";
import {
  PAGE_SIZE,
  type DirectoryError,
  type DirectoryViewer,
  type InitialDirectory,
} from "./directory-data";

function profileMatches(viewer: DirectoryViewer): boolean {
  const profile = getStoredSession();
  return (
    profile?.userId === viewer.id &&
    profile.organizationId === viewer.organizationId
  );
}

export function PeopleDirectory({ initial }: { initial: InitialDirectory }) {
  const params = useParams();
  const locale = (params?.["locale"] as string) ?? "es";
  const t = useTranslations("people");

  const snapshot = typeof initial === "object" ? initial : null;
  const viewer = snapshot?.viewer;
  const [profileMismatch, setProfileMismatch] = React.useState(false);

  React.useLayoutEffect(() => {
    if (!viewer) return;
    // The app shell paints the cached profile after hydration. Recheck before
    // paint so a previous account cannot be shown alongside these rows.
    const recheck = () => setProfileMismatch(!profileMatches(viewer));
    recheck();
    window.addEventListener("storage", recheck);
    return () => window.removeEventListener("storage", recheck);
  }, [viewer]);

  const [employees, setEmployees] = React.useState<EmployeeListItem[]>(
    snapshot?.page?.items ?? [],
  );
  const [page, setPage] = React.useState(1);
  const [total, setTotal] = React.useState(snapshot?.page?.total ?? 0);
  const [departments, setDepartments] = React.useState<Department[]>([]);
  const [loading, setLoading] = React.useState(initial === "browser");
  const [loadError, setLoadError] = React.useState<DirectoryError | null>(
    initial === "signedOut"
      ? "signInRequired"
      : initial === "unavailable" || (snapshot && !snapshot.page)
        ? "loadError"
        : null,
  );
  const [departmentsError, setDepartmentsError] = React.useState(false);
  const [groups, setGroups] = React.useState<OrgGroup[]>([]);
  const [groupsError, setGroupsError] = React.useState(false);
  const requestSequence = React.useRef(0);
  const [filters, setFilters] = React.useState<DirectoryFilterValues>({
    search: "",
    departmentId: "",
    groupId: "",
    primaryOnly: false,
    status: "",
  });

  const hasDirectorySession = React.useCallback(() => {
    if (initial === "signedOut" || initial === "unavailable") return false;
    return viewer ? profileMatches(viewer) : getStoredSession() !== null;
  }, [initial, viewer]);

  const fetchEmployees = React.useCallback(async () => {
    const sequence = ++requestSequence.current;
    setLoading(true);
    setLoadError(null);
    if (!hasDirectorySession()) {
      setEmployees([]);
      setTotal(0);
      setLoadError("signInRequired");
      setLoading(false);
      return;
    }
    const { search, departmentId, groupId, primaryOnly, status } = filters;
    try {
      const res = await getApiClient().listEmployees({
        page,
        pageSize: PAGE_SIZE,
        search: search || undefined,
        departmentId: departmentId || undefined,
        groupId: groupId || undefined,
        membership: departmentId && primaryOnly ? "primary" : undefined,
        status: status || undefined,
      });
      if (sequence !== requestSequence.current) return;
      const availablePages = Math.max(1, Math.ceil(res.total / PAGE_SIZE));
      if (page > availablePages) {
        setPage(availablePages);
        return;
      }
      setEmployees(res.items);
      setTotal(res.total);
    } catch {
      if (sequence === requestSequence.current) {
        setEmployees([]);
        setLoadError("loadError");
      }
    } finally {
      if (sequence === requestSequence.current) setLoading(false);
    }
  }, [hasDirectorySession, page, filters]);

  // The server already answered the first query. Keep subsequent filter
  // changes and pagination on the normal browser API path.
  const lastFetch = React.useRef(initial === "browser" ? null : fetchEmployees);
  React.useEffect(() => {
    if (lastFetch.current === fetchEmployees) return;
    lastFetch.current = fetchEmployees;
    void fetchEmployees();
  }, [fetchEmployees]);

  const fetchDepartments = React.useCallback(() => {
    if (!hasDirectorySession()) return;
    setDepartmentsError(false);
    void getApiClient()
      .listDepartments()
      .then((depts) => setDepartments(depts))
      .catch(() => {
        setDepartments([]);
        setDepartmentsError(true);
      });
  }, [hasDirectorySession]);
  React.useEffect(() => {
    fetchDepartments();
  }, [fetchDepartments]);

  // ORG-007: active projects and areas for the membership filter.
  const fetchGroups = React.useCallback(() => {
    if (!hasDirectorySession()) return;
    setGroupsError(false);
    void getApiClient()
      .listOrgGroups()
      .then((list) => setGroups(list))
      .catch(() => {
        setGroups([]);
        setGroupsError(true);
      });
  }, [hasDirectorySession]);
  React.useEffect(() => {
    fetchGroups();
  }, [fetchGroups]);

  return (
    <div className="space-y-6">
      <PageHeader
        title={t("title")}
        description={t("description")}
        actions={
          <>
            <div className="flex items-center rounded-input border border-border bg-surface p-1">
              <span className="rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground shadow-xs">
                {t("directory")}
              </span>
              <Link
                href={`/${locale}/people/org-chart`}
                className="rounded-md px-3 py-1.5 text-xs font-medium text-muted-foreground hover:text-foreground transition-colors"
              >
                {t("orgChart")}
              </Link>
            </div>

            {!profileMismatch && <DirectoryExportButton filters={filters} />}
            {!profileMismatch && (
              <InviteEmployeeDialog departments={departments} />
            )}
          </>
        }
      />

      {!profileMismatch && initial !== "unavailable" && (
        <>
          <DirectoryFilters
            values={filters}
            departments={departments}
            groups={groups}
            onChange={(nextFilters) => {
              setLoading(true);
              setPage(1);
              setFilters(nextFilters);
            }}
          />

          {departmentsError && (
            <div
              role="status"
              className="flex flex-wrap items-center gap-3 text-sm text-muted-foreground"
            >
              <span>{t("departmentsError")}</span>
              <button
                type="button"
                className="text-primary underline"
                onClick={fetchDepartments}
              >
                {t("retry")}
              </button>
            </div>
          )}

          {groupsError && (
            <div
              role="status"
              className="flex flex-wrap items-center gap-3 text-sm text-muted-foreground"
            >
              <span>{t("groupsError")}</span>
              <button
                type="button"
                className="text-primary underline"
                onClick={fetchGroups}
              >
                {t("retry")}
              </button>
            </div>
          )}
        </>
      )}

      <DirectoryResults
        employees={profileMismatch ? [] : employees}
        error={profileMismatch ? "signInRequired" : loadError}
        loading={!profileMismatch && loading}
        locale={locale}
        page={page}
        total={profileMismatch ? 0 : total}
        onRetry={() => {
          if (initial === "unavailable") window.location.reload();
          else void fetchEmployees();
        }}
        onPageChange={(nextPage) => {
          setLoading(true);
          setPage(nextPage);
        }}
      />
    </div>
  );
}
