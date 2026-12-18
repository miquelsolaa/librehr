"use client";

import * as React from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { ArrowLeft, ChevronLeft, User, Briefcase } from "lucide-react";
import { StatusPill, PageHeader } from "@librehr/ui";
import { EmploymentHistory } from "@/components/employment-history";
import { EmployeeMemberships } from "@/components/employee-memberships";
import { AssignChecklistDialog } from "@/components/assign-checklist-dialog";
import { LoadError } from "@/components/load-error";
import { getStoredSession } from "@/lib/auth";
import { CustomFieldsCard } from "./custom-fields-card";
import { EmergencyContactsCard } from "./emergency-contacts-card";
import { KioskAccessCard } from "./kiosk-access-card";
import { ProfileField } from "./profile-field";
import { SelfServiceDialog } from "./self-service-dialog";
import { SensitiveFieldReveal } from "./sensitive-field-reveal";
import { TerminateDialog } from "./terminate-dialog";
import { TwoFactorResetCard } from "./two-factor-reset-card";
import { useEmployeeProfile } from "./use-employee-profile";

export default function EmployeeDetailPage() {
  const params = useParams();
  const locale = (params?.["locale"] as string) ?? "es";
  const id = (params?.["id"] as string) ?? "";

  const t = useTranslations("people");
  const tProfile = useTranslations("people.profile");
  const tCommon = useTranslations("common");

  const terminationReasonLabel = (value: string | null | undefined): string => {
    switch (value) {
      case "voluntary_resignation":
        return tProfile("voluntaryResignation");
      case "dismissal_disciplinary":
        return tProfile("dismissalDisciplinary");
      case "dismissal_objective":
        return tProfile("dismissalObjective");
      case "contract_expiry":
        return tProfile("contractExpiry");
      case "retirement":
        return tProfile("retirement");
      case "other":
        return tProfile("other");
      default:
        return value ?? "—";
    }
  };

  const profile = useEmployeeProfile(id);
  const { employee, setEmployee } = profile;

  const [isAdmin, setIsAdmin] = React.useState(false);

  React.useEffect(() => {
    setIsAdmin(getStoredSession()?.role === "admin");
  }, []);

  if (profile.loading) {
    return (
      <div className="flex h-64 items-center justify-center">
        <span className="text-sm text-muted-foreground">
          {tCommon("loading")}
        </span>
      </div>
    );
  }

  if (!employee) {
    return (
      <div className="space-y-4">
        <Link
          href={`/${locale}/people`}
          className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="h-4 w-4" />
          <span>{t("title")}</span>
        </Link>
        {profile.loadFailure === "notFound" ? (
          <p role="alert" className="text-sm text-foreground">
            {tProfile("notFound")}
          </p>
        ) : (
          <LoadError
            message={tProfile("loadError")}
            retryLabel={t("retry")}
            onRetry={profile.retry}
          />
        )}
      </div>
    );
  }

  const isTerminated = employee.status === "terminated";

  return (
    <div className="space-y-6">
      <PageHeader
        breadcrumb={
          <Link
            href={`/${locale}/people`}
            className="inline-flex items-center gap-1 rounded-input text-muted-foreground hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-focus-ring"
          >
            <ChevronLeft className="h-4 w-4" aria-hidden="true" />
            {t("title")}
          </Link>
        }
        title={
          employee.preferredName
            ? `${employee.preferredName} (${employee.firstName}) ${employee.lastName}`
            : `${employee.firstName} ${employee.lastName}`
        }
        description={
          // Status sits beside the job title, not inside the h1, so the
          // heading's accessible name stays the employee's name.
          <span className="inline-flex flex-wrap items-center gap-2">
            <span>{employee.jobTitle ?? tProfile("noJobTitle")}</span>
            <StatusPill
              status={
                employee.status === "active"
                  ? "active"
                  : employee.status === "on_leave"
                    ? "pending"
                    : "rejected"
              }
              label={
                employee.status === "active"
                  ? t("statusActive")
                  : employee.status === "on_leave"
                    ? t("statusOnLeave")
                    : t("statusTerminated")
              }
            />
          </span>
        }
        actions={
          <>
            {isAdmin && (
              <AssignChecklistDialog
                key={employee.id}
                employeeId={employee.id}
                locale={locale}
              />
            )}
            {!isTerminated && (
              <TerminateDialog
                key={`terminate-${employee.id}`}
                employeeId={employee.id}
                onTerminated={setEmployee}
              />
            )}
          </>
        }
      />

      {/* Grid: Personal Info & Employment Info */}
      <div className="grid gap-6 md:grid-cols-2">
        {/* Personal Data Card */}
        <div className="rounded-card border border-border bg-surface p-6 space-y-4">
          <div className="flex items-center justify-between border-b border-border pb-3">
            <div className="flex items-center gap-2">
              <User className="h-5 w-5 text-primary" />
              <h2 className="text-base font-semibold text-foreground">
                {tProfile("personalInfo")}
              </h2>
            </div>

            <SelfServiceDialog
              key={employee.id}
              employee={employee}
              onSaved={setEmployee}
            />
          </div>

          <div className="grid gap-3 text-sm">
            <ProfileField
              label={tProfile("fullName")}
              valueClassName="font-medium text-foreground"
            >
              {employee.firstName} {employee.lastName}
            </ProfileField>
            {employee.preferredName && (
              <ProfileField label={tProfile("preferredName")}>
                {employee.preferredName}
              </ProfileField>
            )}
            <ProfileField label={tProfile("email")}>
              {employee.email}
            </ProfileField>
            <ProfileField label={tProfile("phone")}>
              {employee.phone ?? "—"}
            </ProfileField>
            <ProfileField label={tProfile("address")}>
              {employee.address ?? "—"}
            </ProfileField>
            <ProfileField label={tProfile("birthDate")}>
              {employee.birthDate ?? "—"}
            </ProfileField>
          </div>
        </div>

        {/* Employment & Contracts Card */}
        <div className="rounded-card border border-border bg-surface p-6 space-y-4">
          <div className="flex items-center gap-2 border-b border-border pb-3">
            <Briefcase className="h-5 w-5 text-primary" />
            <h2 className="text-base font-semibold text-foreground">
              {tProfile("employmentInfo")}
            </h2>
          </div>

          <div className="grid gap-3 text-sm">
            <ProfileField
              label={tProfile("department")}
              valueClassName="font-medium text-foreground"
            >
              {employee.departmentName ?? "—"}
            </ProfileField>
            <ProfileField label={tProfile("location")}>
              {employee.locationName ?? "—"}
            </ProfileField>
            <ProfileField label={tProfile("manager")}>
              {employee.managerName ?? "—"}
            </ProfileField>
            <ProfileField
              label={tProfile("contractType")}
              valueClassName="text-foreground uppercase text-xs font-mono font-medium"
            >
              {employee.employmentType ?? "—"}
            </ProfileField>
            <ProfileField label={tProfile("weeklyHours")}>
              {typeof employee.workingHoursPerWeek !== "number"
                ? "—"
                : tProfile("historyHoursValue", {
                    hours: employee.workingHoursPerWeek,
                  })}
            </ProfileField>
            <ProfileField label={tProfile("startDate")}>
              {employee.startDate ?? "—"}
            </ProfileField>

            {isTerminated && (
              <div className="rounded-card bg-danger/10 p-3 border border-danger/20 text-xs">
                <span className="font-semibold text-danger block">
                  {tProfile("terminateTitle")}: {employee.terminationDate}
                </span>
                <span className="text-muted-foreground">
                  {tProfile("terminationReasonValue", {
                    reason: terminationReasonLabel(employee.terminationReason),
                  })}
                </span>
              </div>
            )}
          </div>
        </div>
      </div>

      <EmploymentHistory
        key={employee.id}
        employeeId={employee.id}
        onPeriodAdded={profile.refreshEmployee}
      />

      <EmployeeMemberships
        key={`memberships-${employee.id}`}
        employeeId={employee.id}
        primaryDepartmentId={employee.departmentId}
      />

      {/* Sensitive Statutory Fields (EMP-004) */}
      <SensitiveFieldReveal
        key={`sensitive-${employee.id}`}
        employee={employee}
      />

      {/* Emergency Contacts & Custom Fields Grid */}
      <div className="grid gap-6 md:grid-cols-2">
        {/* Emergency Contacts (EMP-002) */}
        <EmergencyContactsCard
          key={`contacts-${employee.id}`}
          employeeId={employee.id}
          contacts={profile.contacts}
          loadError={profile.contactsError}
          onChanged={profile.reloadExtras}
        />

        {/* Custom Profile Fields (ORG-005) */}
        <CustomFieldsCard
          key={`fields-${employee.id}`}
          employeeId={employee.id}
          customFields={profile.customFields}
          allDefinitions={profile.allDefinitions}
          onChanged={profile.reloadExtras}
        />

        {/* Kiosk PIN & Badge Access (TIM-010) */}
        <KioskAccessCard employeeId={id} isAdmin={isAdmin} />

        {isAdmin && !isTerminated && (
          <TwoFactorResetCard employeeId={id} userId={employee.userId} />
        )}
      </div>
    </div>
  );
}
