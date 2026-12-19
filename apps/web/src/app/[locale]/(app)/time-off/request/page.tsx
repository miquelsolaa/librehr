"use client";

import * as React from "react";
import { useRouter, useParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { Button, Input, Badge, PageHeader } from "@librehr/ui";
import { AlertTriangle, ChevronLeft, Paperclip } from "lucide-react";
import Link from "next/link";
import { getStoredSession } from "@/lib/auth";
import { getApiClient } from "@/lib/api-client";
import { LEAVE_NOTES_MAX_LENGTH } from "@librehr/contracts";
import { LeaveNotesField } from "@/components/leave-notes-field";
import { LoadError } from "@/components/load-error";
import { leaveSubmitErrorKey } from "./submit-error";
import { useLeaveFormOptions } from "./use-leave-form-options";
import { HalfDayCheckbox } from "./half-day-checkbox";

export default function RequestLeavePage() {
  const router = useRouter();
  const params = useParams();
  const locale = (params?.["locale"] as string | undefined) ?? "ca";

  const t = useTranslations("timeOff");
  const tNav = useTranslations("nav");
  const tCommon = useTranslations("common");

  const { leaveTypes, blackouts, typesFailed, retry } = useLeaveFormOptions();
  const [chosenType, setSelectedType] = React.useState("");
  // The first type is preselected once the types arrive.
  const selectedType = chosenType || leaveTypes[0]?.id || "";
  const [startDate, setStartDate] = React.useState("");
  const [endDate, setEndDate] = React.useState("");
  const [halfDayStart, setHalfDayStart] = React.useState(false);
  const [halfDayEnd, setHalfDayEnd] = React.useState(false);
  const [notes, setNotes] = React.useState("");
  const [submitting, setSubmitting] = React.useState(false);
  // PRIV-8 (D-17): the server refuses longer notes; the form blocks them first.
  const notesTooLong = notes.length > LEAVE_NOTES_MAX_LENGTH;
  const [error, setError] = React.useState<string | null>(null);

  const activeBlackoutConflict = React.useMemo(() => {
    if (!startDate || !endDate) return null;
    return (
      blackouts.find(
        (b) =>
          (startDate >= b.startDate && startDate <= b.endDate) ||
          (endDate >= b.startDate && endDate <= b.endDate) ||
          (startDate <= b.startDate && endDate >= b.endDate),
      ) ?? null
    );
  }, [startDate, endDate, blackouts]);

  const currentType = React.useMemo(() => {
    return leaveTypes.find((t) => t.id === selectedType);
  }, [leaveTypes, selectedType]);
  // LEA-001: a whole-days type never sends half days, even if ticked before.
  const halfDaysAllowed = currentType?.halfDaysAllowed !== false;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const session = getStoredSession();
    if (!session) return;

    if (!startDate || !endDate) {
      setError(t("validationDates"));
      return;
    }
    if (notesTooLong) return;

    setSubmitting(true);
    try {
      const client = getApiClient();
      await client.createLeaveRequest({
        leaveTypeId: selectedType,
        startDate,
        endDate,
        halfDayStart: halfDaysAllowed && halfDayStart,
        halfDayEnd: halfDaysAllowed && halfDayEnd,
        notes: notes || undefined,
      });

      router.push(`/${locale}/time-off`);
    } catch (err: unknown) {
      // Say why it was refused: retrying the same dates would fail again.
      setError(t(leaveSubmitErrorKey(err)));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <PageHeader
        breadcrumb={
          <Link
            href={`/${locale}/time-off`}
            className="inline-flex items-center gap-1 rounded-input text-muted-foreground hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-focus-ring"
          >
            <ChevronLeft className="h-4 w-4" aria-hidden="true" />
            {tNav("timeOff")}
          </Link>
        }
        title={t("requestFormTitle")}
        description={t("requestFormSubtitle")}
      />

      <div className="rounded-card border border-border bg-surface p-6">
        {error && (
          <div
            role="alert"
            className="mt-4 rounded-md bg-danger/10 p-3 first:mt-0 text-sm text-danger"
          >
            {error}
          </div>
        )}

        {activeBlackoutConflict && (
          <div className="mt-4 flex items-start gap-3 rounded-lg border border-warning/30 first:mt-0 bg-warning/10 p-3.5 text-sm text-warning">
            <AlertTriangle className="h-5 w-5 text-warning shrink-0 mt-0.5" />
            <div>
              <p className="font-semibold text-xs uppercase tracking-wider">
                {t("blackoutTitle")}
              </p>
              <p className="mt-0.5 text-xs">
                {activeBlackoutConflict.reason} (
                {t("dateRange", {
                  start: activeBlackoutConflict.startDate,
                  end: activeBlackoutConflict.endDate,
                })}
                )
              </p>
            </div>
          </div>
        )}

        <form
          onSubmit={(e) => void handleSubmit(e)}
          className="mt-6 space-y-4 first:mt-0"
        >
          <div>
            <label
              htmlFor="leave-type"
              className="block text-sm font-medium text-foreground mb-1.5"
            >
              {t("leaveType")}
            </label>
            {typesFailed ? (
              <LoadError
                message={t("leaveTypesLoadError")}
                retryLabel={t("retry")}
                onRetry={retry}
              />
            ) : (
              <select
                id="leave-type"
                value={selectedType}
                onChange={(e) => setSelectedType(e.target.value)}
                className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground focus:outline-hidden focus:ring-2 focus:ring-focus-ring"
                required
              >
                {leaveTypes.map((type) => (
                  <option key={type.id} value={type.id}>
                    {type.name}{" "}
                    {type.isPaid
                      ? `(${t("paidLeave")})`
                      : `(${t("unpaidLeave")})`}
                  </option>
                ))}
              </select>
            )}

            {currentType && (
              <div className="mt-2.5 rounded-lg border border-border bg-surface-raised/60 p-3 space-y-1.5 text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant={currentType.isPaid ? "success" : "secondary"}>
                    {currentType.isPaid ? t("paidLeave") : t("unpaidLeave")}
                  </Badge>
                  {currentType.legalReference && (
                    <Badge variant="outline" className="font-mono text-xs">
                      {currentType.legalReference}
                    </Badge>
                  )}
                  {currentType.countsWorkingDays === false && (
                    <Badge variant="outline">{t("countsCalendarDays")}</Badge>
                  )}
                  {!halfDaysAllowed && (
                    <Badge variant="outline">{t("wholeDaysOnly")}</Badge>
                  )}
                  {currentType.requiresApproval === false && (
                    <Badge variant="outline">{t("noApprovalNeeded")}</Badge>
                  )}
                  {currentType.requiresAttachment && (
                    <Badge variant="warning" className="gap-1 text-xs">
                      <Paperclip className="h-3 w-3" aria-hidden="true" />
                      {t("documentRequired")}
                    </Badge>
                  )}
                </div>
                {currentType.description && (
                  <p className="text-muted-foreground mt-1 text-xs leading-relaxed">
                    {currentType.description}
                  </p>
                )}
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label
                htmlFor="leave-start"
                className="block text-sm font-medium text-foreground mb-1.5"
              >
                {t("startDate")}
              </label>
              <Input
                id="leave-start"
                type="date"
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
                required
              />
              {halfDaysAllowed && (
                <HalfDayCheckbox
                  id="halfDayStart"
                  label={t("halfDayStart")}
                  checked={halfDayStart}
                  onChange={setHalfDayStart}
                />
              )}
            </div>

            <div>
              <label
                htmlFor="leave-end"
                className="block text-sm font-medium text-foreground mb-1.5"
              >
                {t("endDate")}
              </label>
              <Input
                id="leave-end"
                type="date"
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
                required
              />
              {halfDaysAllowed && (
                <HalfDayCheckbox
                  id="halfDayEnd"
                  label={t("halfDayEnd")}
                  checked={halfDayEnd}
                  onChange={setHalfDayEnd}
                />
              )}
            </div>
          </div>

          <LeaveNotesField
            value={notes}
            onChange={setNotes}
            tooLong={notesTooLong}
          />

          <div className="flex justify-end gap-3 pt-4 border-t border-border">
            <Button asChild variant="outline">
              <Link href={`/${locale}/time-off`}>{tCommon("cancel")}</Link>
            </Button>
            <Button
              type="submit"
              variant="default"
              disabled={submitting || notesTooLong || !selectedType}
            >
              {submitting ? t("submitting") : t("submitRequest")}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}
