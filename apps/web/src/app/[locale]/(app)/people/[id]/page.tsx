"use client";

import * as React from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useTranslations } from "next-intl";
import {
  ArrowLeft,
  ChevronLeft,
  User,
  Briefcase,
  ShieldAlert,
  UserMinus,
  PhoneCall,
  Sliders,
  Edit,
  Plus,
  Trash2,
  Tag,
  KeyRound,
} from "lucide-react";
import {
  Button,
  Input,
  StatusPill,
  SecretField,
  Badge,
  Dialog,
  DialogTrigger,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
  PageHeader,
  ConfirmDialog,
} from "@librehr/ui";
import { apiClient } from "../../../../../lib/api-client.js";
import { EmploymentHistory } from "@/components/employment-history";
import { EmployeeMemberships } from "@/components/employee-memberships";
import { AssignChecklistDialog } from "@/components/assign-checklist-dialog";
import { KioskPinDialog } from "@/components/kiosk-pin-dialog";
import { LoadError } from "@/components/load-error";
import { localIsoDate } from "@/lib/format";
import { getStoredSession } from "@/lib/auth";
import { BadgeIdSchema } from "@librehr/contracts";
import type {
  EmployeeProfile,
  TerminationReason,
  EmergencyContact,
  CustomFieldValue,
  CustomFieldDefinition,
} from "@librehr/contracts";

export default function EmployeeDetailPage() {
  const params = useParams();
  const locale = (params?.["locale"] as string) ?? "es";
  const id = (params?.["id"] as string) ?? "";

  const t = useTranslations("people");
  const tProfile = useTranslations("people.profile");
  const tCommon = useTranslations("common");

  // Stored values stay in English for data compatibility; only the label is localized.
  const relationshipLabel = (value: string): string => {
    switch (value) {
      case "Spouse":
        return tProfile("relationshipSpouse");
      case "Parent":
        return tProfile("relationshipParent");
      case "Child":
        return tProfile("relationshipChild");
      case "Sibling":
        return tProfile("relationshipSibling");
      case "Friend":
        return tProfile("relationshipFriend");
      default:
        return value;
    }
  };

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

  const [employee, setEmployee] = React.useState<EmployeeProfile | null>(null);
  const [loading, setLoading] = React.useState(true);
  // "We could not ask" (retry) is not "there is no such employee" (404).
  const [loadFailure, setLoadFailure] = React.useState<
    "notFound" | "error" | null
  >(null);
  const [reloadKey, setReloadKey] = React.useState(0);
  const [revealError, setRevealError] = React.useState(false);
  const [termError, setTermError] = React.useState(false);
  const [selfError, setSelfError] = React.useState(false);
  const [contactError, setContactError] = React.useState(false);
  const [contactDeleteError, setContactDeleteError] = React.useState(false);
  const [pendingContactDelete, setPendingContactDelete] =
    React.useState<EmergencyContact | null>(null);
  const [contactDeleting, setContactDeleting] = React.useState(false);
  const [cfError, setCfError] = React.useState(false);
  const activeEmployeeId = React.useRef<string | null>(null);
  const profileGeneration = React.useRef(0);
  const [revealedDni, setRevealedDni] = React.useState<string | null>(null);
  const [revealedIban, setRevealedIban] = React.useState<string | null>(null);

  // Termination modal state
  const [termOpen, setTermOpen] = React.useState(false);
  const [termDate, setTermDate] = React.useState(() => localIsoDate());
  const [termReason, setTermReason] = React.useState<TerminationReason>(
    "voluntary_resignation",
  );
  const [termSubmitting, setTermSubmitting] = React.useState(false);

  // Self-Service Edit modal state
  const [selfEditOpen, setSelfEditOpen] = React.useState(false);
  const [selfPreferredName, setSelfPreferredName] = React.useState("");
  const [selfPhone, setSelfPhone] = React.useState("");
  const [selfAddress, setSelfAddress] = React.useState("");
  const [selfSubmitting, setSelfSubmitting] = React.useState(false);

  // Emergency Contacts state
  const [contacts, setContacts] = React.useState<EmergencyContact[]>([]);
  const [contactsError, setContactsError] = React.useState(false);
  const [contactOpen, setContactOpen] = React.useState(false);
  const [contactFullName, setContactFullName] = React.useState("");
  const [contactRelationship, setContactRelationship] =
    React.useState("Spouse");
  const [contactPhonePrimary, setContactPhonePrimary] = React.useState("");
  const [contactPhoneSecondary, setContactPhoneSecondary] = React.useState("");
  const [contactIsPrimary, setContactIsPrimary] = React.useState(false);
  const [contactSubmitting, setContactSubmitting] = React.useState(false);

  // Custom Fields state
  const [customFields, setCustomFields] = React.useState<CustomFieldValue[]>(
    [],
  );
  const [allDefinitions, setAllDefinitions] = React.useState<
    CustomFieldDefinition[]
  >([]);
  const [cfModalOpen, setCfModalOpen] = React.useState(false);
  const [selectedFieldDefId, setSelectedFieldDefId] = React.useState("");
  const [fieldValue, setFieldValue] = React.useState("");
  const [cfSubmitting, setCfSubmitting] = React.useState(false);

  // Kiosk PIN & Badge state (TIM-010)
  const [pinSuccess, setPinSuccess] = React.useState(false);
  const [isAdmin, setIsAdmin] = React.useState(false);
  const [badgeModalOpen, setBadgeModalOpen] = React.useState(false);
  const [kioskBadgeId, setKioskBadgeId] = React.useState("");
  const [badgeSubmitting, setBadgeSubmitting] = React.useState(false);
  const [badgeError, setBadgeError] = React.useState<
    "badgeInvalid" | "badgeTaken" | "badgeSaveError" | null
  >(null);
  const [badgeStatus, setBadgeStatus] = React.useState<
    "badgeSaved" | "badgeRemoved" | null
  >(null);

  React.useEffect(() => {
    setIsAdmin(getStoredSession()?.role === "admin");
  }, []);

  const handleBadge = async (e: React.FormEvent | null, remove = false) => {
    e?.preventDefault();
    if (!remove && !BadgeIdSchema.safeParse(kioskBadgeId).success) {
      setBadgeError("badgeInvalid");
      return;
    }
    setBadgeSubmitting(true);
    setBadgeError(null);
    try {
      if (remove) await apiClient.clearEmployeeBadge(id);
      else await apiClient.setEmployeeBadge(id, { badgeId: kioskBadgeId });
      setBadgeStatus(remove ? "badgeRemoved" : "badgeSaved");
      setBadgeModalOpen(false);
      setKioskBadgeId("");
    } catch (err: unknown) {
      const problem =
        typeof err === "object" && err !== null
          ? (err as { code?: unknown; status?: unknown })
          : {};
      setBadgeError(
        problem.code === "BADGE_TAKEN"
          ? "badgeTaken"
          : problem.status === 400
            ? "badgeInvalid"
            : "badgeSaveError",
      );
    } finally {
      setBadgeSubmitting(false);
    }
  };

  const loadExtraData = React.useCallback(async (empId: string) => {
    const generation = profileGeneration.current;
    const [cts, cfs, defs] = await Promise.allSettled([
      apiClient.listEmergencyContacts(empId),
      apiClient.getEmployeeCustomFields(empId),
      apiClient.listCustomFields(),
    ]);
    if (
      activeEmployeeId.current !== empId ||
      profileGeneration.current !== generation
    )
      return;
    if (cts.status === "fulfilled") {
      setContacts(cts.value);
      setContactsError(false);
    } else {
      setContactsError(true);
    }
    if (cfs.status === "fulfilled") setCustomFields(cfs.value);
    if (defs.status === "fulfilled") setAllDefinitions(defs.value);
  }, []);

  React.useEffect(() => {
    if (!id) return;
    const generation = ++profileGeneration.current;
    activeEmployeeId.current = id;
    setLoading(true);
    setLoadFailure(null);
    setRevealError(false);
    setContactDeleteError(false);
    setEmployee(null);
    setContacts([]);
    setContactsError(false);
    setCustomFields([]);
    setAllDefinitions([]);
    setRevealedDni(null);
    setRevealedIban(null);
    apiClient
      .getEmployee(id)
      .then((emp) => {
        if (profileGeneration.current !== generation) return;
        setEmployee(emp);
        setSelfPreferredName(emp.preferredName ?? "");
        setSelfPhone(emp.phone ?? "");
        setSelfAddress(emp.address ?? "");
      })
      .catch((err: unknown) => {
        if (profileGeneration.current !== generation) return;
        setEmployee(null);
        const status =
          typeof err === "object" && err !== null && "status" in err
            ? err.status
            : null;
        setLoadFailure(status === 404 ? "notFound" : "error");
      })
      .finally(() => {
        if (profileGeneration.current === generation) setLoading(false);
      });

    loadExtraData(id);
    return () => {
      if (profileGeneration.current === generation) {
        activeEmployeeId.current = null;
        profileGeneration.current++;
      }
    };
  }, [id, loadExtraData, reloadKey]);

  // A new employment period changes the job data shown here (#131).
  const refreshEmployee = React.useCallback(() => {
    const target = activeEmployeeId.current;
    const generation = profileGeneration.current;
    if (!target) return;
    void apiClient
      .getEmployee(target)
      .then((emp) => {
        if (profileGeneration.current === generation) setEmployee(emp);
      })
      .catch(() => {
        // Keep the profile shown; the history list itself is up to date.
      });
  }, []);

  const handleRevealDni = async () => {
    if (!employee || revealedDni) return;
    setRevealError(false);
    try {
      const res = await apiClient.revealEmployeeField(
        employee.id,
        "nationalId",
      );
      setRevealedDni(res.value);
    } catch {
      setRevealError(true);
    }
  };

  const handleRevealIban = async () => {
    if (!employee || revealedIban) return;
    setRevealError(false);
    try {
      const res = await apiClient.revealEmployeeField(employee.id, "iban");
      setRevealedIban(res.value);
    } catch {
      setRevealError(true);
    }
  };

  const handleTerminate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!employee) return;
    setTermSubmitting(true);
    setTermError(false);
    try {
      const updated = await apiClient.terminateEmployee(employee.id, {
        terminationDate: termDate,
        terminationReason: termReason,
      });
      setEmployee(updated);
      setTermOpen(false);
    } catch {
      setTermError(true);
    } finally {
      setTermSubmitting(false);
    }
  };

  const handleSelfServiceSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!employee) return;
    setSelfSubmitting(true);
    setSelfError(false);
    try {
      const updated = await apiClient.selfServiceUpdate(employee.id, {
        preferredName: selfPreferredName || null,
        phone: selfPhone || null,
        address: selfAddress || null,
      });
      setEmployee(updated);
      setSelfEditOpen(false);
    } catch {
      setSelfError(true);
    } finally {
      setSelfSubmitting(false);
    }
  };

  const handleAddEmergencyContact = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!employee) return;
    setContactSubmitting(true);
    setContactError(false);
    try {
      await apiClient.createEmergencyContact(employee.id, {
        fullName: contactFullName,
        relationship: contactRelationship,
        phonePrimary: contactPhonePrimary,
        phoneSecondary: contactPhoneSecondary || null,
        isPrimary: contactIsPrimary,
      });
      setContactFullName("");
      setContactRelationship("Spouse");
      setContactPhonePrimary("");
      setContactPhoneSecondary("");
      setContactIsPrimary(false);
      setContactOpen(false);
      loadExtraData(employee.id);
    } catch {
      setContactError(true);
    } finally {
      setContactSubmitting(false);
    }
  };

  const handleDeleteEmergencyContact = async () => {
    if (!employee || !pendingContactDelete || contactDeleting) return;
    setContactDeleting(true);
    setContactDeleteError(false);
    try {
      await apiClient.deleteEmergencyContact(
        employee.id,
        pendingContactDelete.id,
      );
      loadExtraData(employee.id);
    } catch {
      setContactDeleteError(true);
    } finally {
      setContactDeleting(false);
    }
  };

  const handleSaveCustomField = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!employee || !selectedFieldDefId) return;
    setCfSubmitting(true);
    setCfError(false);
    try {
      await apiClient.setEmployeeCustomField(employee.id, {
        fieldDefinitionId: selectedFieldDefId,
        value: fieldValue || null,
      });
      setFieldValue("");
      setSelectedFieldDefId("");
      setCfModalOpen(false);
      loadExtraData(employee.id);
    } catch {
      setCfError(true);
    } finally {
      setCfSubmitting(false);
    }
  };

  if (loading) {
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
        {loadFailure === "notFound" ? (
          <p role="alert" className="text-sm text-foreground">
            {tProfile("notFound")}
          </p>
        ) : (
          <LoadError
            message={tProfile("loadError")}
            retryLabel={t("retry")}
            onRetry={() => setReloadKey((key) => key + 1)}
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
              <Dialog open={termOpen} onOpenChange={setTermOpen}>
                <DialogTrigger asChild>
                  <Button
                    variant="outline"
                    className="gap-2 border-danger/40 text-danger hover:bg-danger/10"
                  >
                    <UserMinus className="h-4 w-4" />
                    <span>{tProfile("terminateButton")}</span>
                  </Button>
                </DialogTrigger>
                <DialogContent>
                  <DialogHeader>
                    <DialogTitle>{tProfile("terminateTitle")}</DialogTitle>
                    <DialogDescription>
                      {tProfile("terminateDescription")}
                    </DialogDescription>
                  </DialogHeader>

                  <form onSubmit={handleTerminate} className="space-y-4">
                    <div className="space-y-1.5">
                      <label
                        htmlFor="term-date"
                        className="text-xs font-medium text-foreground"
                      >
                        {tProfile("terminationDate")}
                      </label>
                      <Input
                        id="term-date"
                        type="date"
                        required
                        value={termDate}
                        onChange={(e) => setTermDate(e.target.value)}
                      />
                    </div>

                    <div className="space-y-1.5">
                      <label
                        htmlFor="term-reason"
                        className="text-xs font-medium text-foreground"
                      >
                        {tProfile("terminationReason")}
                      </label>
                      <select
                        id="term-reason"
                        className="flex h-10 w-full rounded-input border border-border bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-focus-ring"
                        value={termReason}
                        onChange={(e) =>
                          setTermReason(e.target.value as TerminationReason)
                        }
                      >
                        <option value="voluntary_resignation">
                          {tProfile("voluntaryResignation")}
                        </option>
                        <option value="dismissal_disciplinary">
                          {tProfile("dismissalDisciplinary")}
                        </option>
                        <option value="dismissal_objective">
                          {tProfile("dismissalObjective")}
                        </option>
                        <option value="contract_expiry">
                          {tProfile("contractExpiry")}
                        </option>
                        <option value="retirement">
                          {tProfile("retirement")}
                        </option>
                        <option value="other">{tProfile("other")}</option>
                      </select>
                    </div>

                    {termError && (
                      <p role="alert" className="text-sm text-danger">
                        {tProfile("terminateError")}
                      </p>
                    )}
                    <DialogFooter>
                      <Button
                        type="button"
                        variant="outline"
                        onClick={() => setTermOpen(false)}
                      >
                        {tCommon("cancel")}
                      </Button>
                      <Button
                        type="submit"
                        variant="danger"
                        disabled={termSubmitting}
                      >
                        {termSubmitting
                          ? tCommon("loading")
                          : tProfile("confirmTermination")}
                      </Button>
                    </DialogFooter>
                  </form>
                </DialogContent>
              </Dialog>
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

            <Dialog open={selfEditOpen} onOpenChange={setSelfEditOpen}>
              <DialogTrigger asChild>
                <Button size="sm" variant="outline" className="gap-1.5 text-xs">
                  <Edit className="h-3.5 w-3.5" />
                  <span>{tProfile("editContact")}</span>
                </Button>
              </DialogTrigger>
              <DialogContent>
                <DialogHeader>
                  <DialogTitle>{tProfile("editContactTitle")}</DialogTitle>
                  <DialogDescription>
                    {tProfile("editContactDescription")}
                  </DialogDescription>
                </DialogHeader>

                <form onSubmit={handleSelfServiceSubmit} className="space-y-4">
                  <div className="space-y-1.5">
                    <label
                      htmlFor="self-preferred-name"
                      className="text-xs font-medium text-foreground"
                    >
                      {tProfile("preferredName")}
                    </label>
                    <Input
                      id="self-preferred-name"
                      placeholder={tProfile("preferredNamePlaceholder")}
                      value={selfPreferredName}
                      onChange={(e) => setSelfPreferredName(e.target.value)}
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label
                      htmlFor="self-phone"
                      className="text-xs font-medium text-foreground"
                    >
                      {tProfile("phone")}
                    </label>
                    <Input
                      id="self-phone"
                      placeholder="+34 600 000 000"
                      value={selfPhone}
                      onChange={(e) => setSelfPhone(e.target.value)}
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label
                      htmlFor="self-address"
                      className="text-xs font-medium text-foreground"
                    >
                      {tProfile("homeAddress")}
                    </label>
                    <Input
                      id="self-address"
                      placeholder="Carrer Major, 12, 08001 Barcelona"
                      value={selfAddress}
                      onChange={(e) => setSelfAddress(e.target.value)}
                    />
                  </div>

                  {selfError && (
                    <p role="alert" className="text-sm text-danger">
                      {tProfile("selfSaveError")}
                    </p>
                  )}
                  <DialogFooter>
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => setSelfEditOpen(false)}
                    >
                      {tCommon("cancel")}
                    </Button>
                    <Button type="submit" disabled={selfSubmitting}>
                      {selfSubmitting ? tCommon("loading") : tCommon("save")}
                    </Button>
                  </DialogFooter>
                </form>
              </DialogContent>
            </Dialog>
          </div>

          <div className="grid gap-3 text-sm">
            <div>
              <span className="text-xs text-muted-foreground block">
                {tProfile("fullName")}
              </span>
              <span className="font-medium text-foreground">
                {employee.firstName} {employee.lastName}
              </span>
            </div>

            {employee.preferredName && (
              <div>
                <span className="text-xs text-muted-foreground block">
                  {tProfile("preferredName")}
                </span>
                <span className="text-foreground">
                  {employee.preferredName}
                </span>
              </div>
            )}

            <div>
              <span className="text-xs text-muted-foreground block">
                {tProfile("email")}
              </span>
              <span className="text-foreground">{employee.email}</span>
            </div>

            <div>
              <span className="text-xs text-muted-foreground block">
                {tProfile("phone")}
              </span>
              <span className="text-foreground">{employee.phone ?? "—"}</span>
            </div>

            <div>
              <span className="text-xs text-muted-foreground block">
                {tProfile("address")}
              </span>
              <span className="text-foreground">{employee.address ?? "—"}</span>
            </div>

            <div>
              <span className="text-xs text-muted-foreground block">
                {tProfile("birthDate")}
              </span>
              <span className="text-foreground">
                {employee.birthDate ?? "—"}
              </span>
            </div>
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
            <div>
              <span className="text-xs text-muted-foreground block">
                {tProfile("department")}
              </span>
              <span className="font-medium text-foreground">
                {employee.departmentName ?? "—"}
              </span>
            </div>

            <div>
              <span className="text-xs text-muted-foreground block">
                {tProfile("location")}
              </span>
              <span className="text-foreground">
                {employee.locationName ?? "—"}
              </span>
            </div>

            <div>
              <span className="text-xs text-muted-foreground block">
                {tProfile("manager")}
              </span>
              <span className="text-foreground">
                {employee.managerName ?? "—"}
              </span>
            </div>

            <div>
              <span className="text-xs text-muted-foreground block">
                {tProfile("contractType")}
              </span>
              <span className="text-foreground uppercase text-xs font-mono font-medium">
                {employee.employmentType ?? "—"}
              </span>
            </div>

            <div>
              <span className="text-xs text-muted-foreground block">
                {tProfile("weeklyHours")}
              </span>
              <span className="text-foreground">
                {typeof employee.workingHoursPerWeek !== "number"
                  ? "—"
                  : tProfile("historyHoursValue", {
                      hours: employee.workingHoursPerWeek,
                    })}
              </span>
            </div>

            <div>
              <span className="text-xs text-muted-foreground block">
                {tProfile("startDate")}
              </span>
              <span className="text-foreground">
                {employee.startDate ?? "—"}
              </span>
            </div>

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
        onPeriodAdded={refreshEmployee}
      />

      <EmployeeMemberships
        key={`memberships-${employee.id}`}
        employeeId={employee.id}
        primaryDepartmentId={employee.departmentId}
      />

      {/* Sensitive Statutory Fields (EMP-004) */}
      <div className="rounded-card border border-border bg-surface p-6 space-y-4">
        <div className="flex items-center justify-between border-b border-border pb-3">
          <div className="flex items-center gap-2">
            <ShieldAlert className="h-5 w-5 text-warning" />
            <h2 className="text-base font-semibold text-foreground">
              {tProfile("sensitiveTitle")}
            </h2>
          </div>
          <span className="text-xs text-muted-foreground">
            {tProfile("sensitiveNotice")}
          </span>
        </div>

        <div className="grid gap-6 md:grid-cols-2">
          <div>
            <SecretField
              label={tProfile("nationalId")}
              value={
                revealedDni ??
                (employee.hasNationalId ? "••••••••X" : tProfile("notRecorded"))
              }
              onReveal={handleRevealDni}
            />
          </div>

          <div>
            <SecretField
              label={tProfile("iban")}
              value={
                revealedIban ??
                (employee.hasIban
                  ? "ES•• •••• •••• •••• •••• ••••"
                  : tProfile("notRecorded"))
              }
              onReveal={handleRevealIban}
            />
          </div>
        </div>
        {revealError && (
          <p role="alert" className="text-sm text-danger">
            {tProfile("revealError")}
          </p>
        )}
      </div>

      {/* Emergency Contacts & Custom Fields Grid */}
      <div className="grid gap-6 md:grid-cols-2">
        {/* Emergency Contacts (EMP-002) */}
        <div className="rounded-card border border-border bg-surface p-6 space-y-4">
          <div className="flex items-center justify-between border-b border-border pb-3">
            <div className="flex items-center gap-2">
              <PhoneCall className="h-5 w-5 text-primary" />
              <h2 className="text-base font-semibold text-foreground">
                {tProfile("emergencyContactsTitle")}
              </h2>
            </div>

            <Dialog open={contactOpen} onOpenChange={setContactOpen}>
              <DialogTrigger asChild>
                <Button size="sm" variant="outline" className="gap-1.5 text-xs">
                  <Plus className="h-3.5 w-3.5" />
                  <span>{tProfile("addContact")}</span>
                </Button>
              </DialogTrigger>
              <DialogContent>
                <DialogHeader>
                  <DialogTitle>{tProfile("addContactTitle")}</DialogTitle>
                  <DialogDescription>
                    {tProfile("addContactDescription")}
                  </DialogDescription>
                </DialogHeader>

                <form
                  onSubmit={handleAddEmergencyContact}
                  className="space-y-4"
                >
                  <div className="space-y-1.5">
                    <label
                      htmlFor="ec-name"
                      className="text-xs font-medium text-foreground"
                    >
                      {tProfile("contactFullName")}
                    </label>
                    <Input
                      id="ec-name"
                      required
                      placeholder={tProfile("contactNamePlaceholder")}
                      value={contactFullName}
                      onChange={(e) => setContactFullName(e.target.value)}
                    />
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1.5">
                      <label
                        htmlFor="ec-rel"
                        className="text-xs font-medium text-foreground"
                      >
                        {tProfile("relationship")}
                      </label>
                      <select
                        id="ec-rel"
                        className="flex h-10 w-full rounded-input border border-border bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-focus-ring"
                        value={contactRelationship}
                        onChange={(e) => setContactRelationship(e.target.value)}
                      >
                        <option value="Spouse">
                          {tProfile("relationshipSpouse")}
                        </option>
                        <option value="Parent">
                          {tProfile("relationshipParent")}
                        </option>
                        <option value="Child">
                          {tProfile("relationshipChild")}
                        </option>
                        <option value="Sibling">
                          {tProfile("relationshipSibling")}
                        </option>
                        <option value="Friend">
                          {tProfile("relationshipFriend")}
                        </option>
                      </select>
                    </div>

                    <div className="space-y-1.5">
                      <label
                        htmlFor="ec-phone-prim"
                        className="text-xs font-medium text-foreground"
                      >
                        {tProfile("primaryPhone")}
                      </label>
                      <Input
                        id="ec-phone-prim"
                        required
                        placeholder="+34 611 222 333"
                        value={contactPhonePrimary}
                        onChange={(e) => setContactPhonePrimary(e.target.value)}
                      />
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <label
                      htmlFor="ec-phone-sec"
                      className="text-xs font-medium text-foreground"
                    >
                      {tProfile("secondaryPhone")}
                    </label>
                    <Input
                      id="ec-phone-sec"
                      placeholder="+34 930 111 222"
                      value={contactPhoneSecondary}
                      onChange={(e) => setContactPhoneSecondary(e.target.value)}
                    />
                  </div>

                  <div className="flex items-center gap-2 pt-1">
                    <input
                      id="ec-primary"
                      type="checkbox"
                      checked={contactIsPrimary}
                      onChange={(e) => setContactIsPrimary(e.target.checked)}
                      className="h-4 w-4 rounded-sm border-border text-primary focus:ring-primary"
                    />
                    <label
                      htmlFor="ec-primary"
                      className="text-xs text-foreground cursor-pointer select-none"
                    >
                      {tProfile("primaryContactCheckbox")}
                    </label>
                  </div>

                  {contactError && (
                    <p role="alert" className="text-sm text-danger">
                      {tProfile("contactSaveError")}
                    </p>
                  )}
                  <DialogFooter>
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => setContactOpen(false)}
                    >
                      {tCommon("cancel")}
                    </Button>
                    <Button type="submit" disabled={contactSubmitting}>
                      {contactSubmitting
                        ? tCommon("loading")
                        : tProfile("saveContact")}
                    </Button>
                  </DialogFooter>
                </form>
              </DialogContent>
            </Dialog>
          </div>

          <div className="space-y-3">
            {contactsError && (
              <p role="alert" className="text-sm text-danger">
                {tProfile("contactsLoadError")}
              </p>
            )}
            {contactDeleteError && (
              <p role="alert" className="text-sm text-danger">
                {tProfile("contactDeleteError")}
              </p>
            )}
            {!contactsError && contacts.length === 0 ? (
              <p className="text-xs text-muted-foreground py-2">
                {tProfile("noContacts")}
              </p>
            ) : (
              contacts.map((c) => (
                <div
                  key={c.id}
                  className="flex items-center justify-between rounded-md border border-border p-3 bg-surface-raised"
                >
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-semibold text-sm text-foreground">
                        {c.fullName}
                      </span>
                      <Badge variant="outline" className="text-xs">
                        {relationshipLabel(c.relationship)}
                      </Badge>
                      {c.isPrimary && (
                        <Badge className="text-xs bg-primary/20 text-primary border-primary/30">
                          {tProfile("primaryBadge")}
                        </Badge>
                      )}
                    </div>
                    <div className="text-xs text-muted-foreground pt-1 flex items-center gap-2">
                      <span>{c.phonePrimary}</span>
                      {c.phoneSecondary && (
                        <>
                          <span>&middot;</span>
                          <span>{c.phoneSecondary}</span>
                        </>
                      )}
                    </div>
                  </div>

                  <Button
                    size="sm"
                    variant="outline"
                    className="h-8 w-8 p-0 text-danger hover:bg-danger/10 hover:text-danger"
                    disabled={contactDeleting}
                    onClick={() => setPendingContactDelete(c)}
                    aria-label={tProfile("deleteContact", { name: c.fullName })}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </div>
              ))
            )}
          </div>
          <ConfirmDialog
            open={pendingContactDelete !== null}
            onOpenChange={(open) => {
              if (!open) setPendingContactDelete(null);
            }}
            title={tProfile("deleteContactTitle")}
            description={tProfile("deleteContactDescription", {
              name: pendingContactDelete?.fullName ?? "",
            })}
            confirmText={tCommon("delete")}
            cancelText={tCommon("cancel")}
            isLoading={contactDeleting}
            onConfirm={handleDeleteEmergencyContact}
          />
        </div>

        {/* Custom Profile Fields (ORG-005) */}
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
                  <Button
                    size="sm"
                    variant="outline"
                    className="gap-1.5 text-xs"
                  >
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
                        {cfSubmitting
                          ? tCommon("loading")
                          : tProfile("saveValue")}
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

        {/* Kiosk PIN & Badge Access (TIM-010) */}
        <div className="rounded-lg border border-border bg-surface p-6 space-y-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <KeyRound className="h-4 w-4 text-primary" />
              <h2 className="text-base font-semibold text-foreground">
                {tProfile("kioskTitle")}
              </h2>
            </div>

            <KioskPinDialog
              employeeId={id}
              onSaved={() => setPinSuccess(true)}
            />
          </div>

          <p className="text-xs text-muted-foreground">
            {pinSuccess ? tProfile("pinActive") : tProfile("pinHint")}
          </p>

          {isAdmin && (
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-4">
              <p role="status" className="text-xs text-muted-foreground">
                {badgeStatus ? tProfile(badgeStatus) : null}
              </p>
              <Dialog
                open={badgeModalOpen}
                onOpenChange={(open) => {
                  setBadgeModalOpen(open);
                  setBadgeError(null);
                }}
              >
                <DialogTrigger asChild>
                  <Button size="sm" variant="outline" className="text-xs">
                    {tProfile("setBadge")}
                  </Button>
                </DialogTrigger>
                <DialogContent>
                  <DialogHeader>
                    <DialogTitle>{tProfile("badgeDialogTitle")}</DialogTitle>
                    <DialogDescription>
                      {tProfile("badgeDialogDescription")}
                    </DialogDescription>
                  </DialogHeader>
                  <form
                    onSubmit={(e) => void handleBadge(e)}
                    className="space-y-4 pt-2"
                    noValidate
                  >
                    <div className="space-y-1.5">
                      <label
                        htmlFor="kiosk-badge-input"
                        className="text-xs font-medium text-foreground"
                      >
                        {tProfile("badgeLabel")}
                      </label>
                      <Input
                        id="kiosk-badge-input"
                        type="text"
                        autoComplete="off"
                        maxLength={64}
                        placeholder={tProfile("badgePlaceholder")}
                        value={kioskBadgeId}
                        onChange={(e) => setKioskBadgeId(e.target.value)}
                        aria-invalid={badgeError ? true : undefined}
                        aria-describedby={
                          badgeError ? "kiosk-badge-error" : "kiosk-badge-hint"
                        }
                        required
                      />
                      {badgeError ? (
                        <p
                          id="kiosk-badge-error"
                          role="alert"
                          className="text-xs text-danger"
                        >
                          {tProfile(badgeError)}
                        </p>
                      ) : (
                        <p
                          id="kiosk-badge-hint"
                          className="text-xs text-muted-foreground"
                        >
                          {tProfile("badgeFormatHint")}
                        </p>
                      )}
                    </div>
                    <DialogFooter>
                      <Button
                        type="button"
                        variant="outline"
                        disabled={badgeSubmitting}
                        onClick={() => void handleBadge(null, true)}
                      >
                        {tProfile("removeBadge")}
                      </Button>
                      <Button type="submit" disabled={badgeSubmitting}>
                        {badgeSubmitting
                          ? tCommon("loading")
                          : tProfile("saveBadge")}
                      </Button>
                    </DialogFooter>
                  </form>
                </DialogContent>
              </Dialog>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
