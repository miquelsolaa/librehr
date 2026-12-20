"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { PhoneCall, Trash2 } from "lucide-react";
import { Badge, Button, ConfirmDialog } from "@librehr/ui";
import type { EmergencyContact } from "@librehr/contracts";
import { apiClient } from "@/lib/api-client";
import {
  EmergencyContactDialog,
  RELATIONSHIPS,
} from "./emergency-contact-dialog";

/** Emergency contacts of one employee (EMP-002): list, add and delete. */
export function EmergencyContactsCard({
  employeeId,
  contacts,
  loadError,
  onChanged,
}: {
  employeeId: string;
  contacts: EmergencyContact[];
  loadError: boolean;
  onChanged: () => void;
}) {
  const tProfile = useTranslations("people.profile");
  const tCommon = useTranslations("common");
  const [contactDeleteError, setContactDeleteError] = React.useState(false);
  const [pendingContactDelete, setPendingContactDelete] =
    React.useState<EmergencyContact | null>(null);
  const [contactDeleting, setContactDeleting] = React.useState(false);

  // Stored values stay in English for data compatibility; only the label is localized.
  const relationshipLabel = (value: string): string => {
    const known = RELATIONSHIPS.find(([stored]) => stored === value);
    return known ? tProfile(known[1]) : value;
  };

  const handleDeleteEmergencyContact = async () => {
    if (!pendingContactDelete || contactDeleting) return;
    setContactDeleting(true);
    setContactDeleteError(false);
    try {
      await apiClient.deleteEmergencyContact(
        employeeId,
        pendingContactDelete.id,
      );
      onChanged();
    } catch {
      setContactDeleteError(true);
    } finally {
      setContactDeleting(false);
    }
  };

  return (
    <div className="rounded-card border border-border bg-surface p-6 space-y-4">
      <div className="flex items-center justify-between border-b border-border pb-3">
        <div className="flex items-center gap-2">
          <PhoneCall className="h-5 w-5 text-primary" />
          <h2 className="text-base font-semibold text-foreground">
            {tProfile("emergencyContactsTitle")}
          </h2>
        </div>

        <EmergencyContactDialog employeeId={employeeId} onSaved={onChanged} />
      </div>

      <div className="space-y-3">
        {loadError && (
          <p role="alert" className="text-sm text-danger">
            {tProfile("contactsLoadError")}
          </p>
        )}
        {contactDeleteError && (
          <p role="alert" className="text-sm text-danger">
            {tProfile("contactDeleteError")}
          </p>
        )}
        {!loadError && contacts.length === 0 ? (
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
  );
}
