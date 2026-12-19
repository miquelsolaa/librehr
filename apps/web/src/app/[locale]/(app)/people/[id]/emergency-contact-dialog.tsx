"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { Plus } from "lucide-react";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  Input,
} from "@librehr/ui";
import { apiClient } from "@/lib/api-client";

/** Stored value and the key of its translated label. */
export const RELATIONSHIPS = [
  ["Spouse", "relationshipSpouse"],
  ["Parent", "relationshipParent"],
  ["Child", "relationshipChild"],
  ["Sibling", "relationshipSibling"],
  ["Friend", "relationshipFriend"],
] as const;

const labelClass = "text-xs font-medium text-foreground";

/** "Add contact" button and form for an employee's emergency contacts. */
export function EmergencyContactDialog({
  employeeId,
  onSaved,
}: {
  employeeId: string;
  onSaved: () => void;
}) {
  const tProfile = useTranslations("people.profile");
  const tCommon = useTranslations("common");
  const [contactOpen, setContactOpen] = React.useState(false);
  const [contactFullName, setContactFullName] = React.useState("");
  const [contactRelationship, setContactRelationship] =
    React.useState("Spouse");
  const [contactPhonePrimary, setContactPhonePrimary] = React.useState("");
  const [contactPhoneSecondary, setContactPhoneSecondary] = React.useState("");
  const [contactIsPrimary, setContactIsPrimary] = React.useState(false);
  const [contactSubmitting, setContactSubmitting] = React.useState(false);
  const [contactError, setContactError] = React.useState(false);

  const handleAddEmergencyContact = async (e: React.FormEvent) => {
    e.preventDefault();
    setContactSubmitting(true);
    setContactError(false);
    try {
      await apiClient.createEmergencyContact(employeeId, {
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
      onSaved();
    } catch {
      setContactError(true);
    } finally {
      setContactSubmitting(false);
    }
  };

  return (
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

        <form onSubmit={handleAddEmergencyContact} className="space-y-4">
          <div className="space-y-1.5">
            <label htmlFor="ec-name" className={labelClass}>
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
              <label htmlFor="ec-rel" className={labelClass}>
                {tProfile("relationship")}
              </label>
              <select
                id="ec-rel"
                className="flex h-10 w-full rounded-input border border-border bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-focus-ring"
                value={contactRelationship}
                onChange={(e) => setContactRelationship(e.target.value)}
              >
                {RELATIONSHIPS.map(([stored, key]) => (
                  <option key={stored} value={stored}>
                    {tProfile(key)}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="ec-phone-prim" className={labelClass}>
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
            <label htmlFor="ec-phone-sec" className={labelClass}>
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
              {contactSubmitting ? tCommon("loading") : tProfile("saveContact")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
