"use client";

import { useTranslations } from "next-intl";
import { LEAVE_NOTES_MAX_LENGTH } from "@librehr/contracts";

/**
 * The note on a leave request (PRIV-8, D-17). The hint tells people to keep
 * medical details out (COMPLIANCE.md section 2); the counter and the alert
 * show the cap. The parent blocks submission while `tooLong` holds.
 */
export function LeaveNotesField({
  value,
  onChange,
  tooLong,
}: {
  value: string;
  onChange: (next: string) => void;
  tooLong: boolean;
}) {
  const t = useTranslations("timeOff");
  return (
    <div>
      <label
        htmlFor="leave-notes"
        className="block text-sm font-medium text-foreground mb-1.5"
      >
        {t("notes")}
      </label>
      <textarea
        id="leave-notes"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        rows={3}
        aria-describedby="leave-notes-hint"
        aria-invalid={tooLong || undefined}
        className="w-full rounded-md border border-border bg-background p-3 text-sm text-foreground focus:outline-hidden focus:ring-2 focus:ring-focus-ring"
        placeholder={t("notesPlaceholder")}
      />
      <div
        id="leave-notes-hint"
        className="mt-1.5 flex justify-between gap-3 text-xs text-muted-foreground"
      >
        <span>{t("notesHint")}</span>
        <span
          aria-live="polite"
          className={tooLong ? "shrink-0 font-medium text-danger" : "shrink-0"}
        >
          {t("notesCounter", {
            count: value.length,
            max: LEAVE_NOTES_MAX_LENGTH,
          })}
        </span>
      </div>
      {tooLong && (
        <p role="alert" className="mt-1.5 text-sm text-danger">
          {t("notesTooLong", { max: LEAVE_NOTES_MAX_LENGTH })}
        </p>
      )}
    </div>
  );
}
