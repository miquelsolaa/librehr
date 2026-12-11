"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { Edit } from "lucide-react";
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
import type { EmployeeProfile } from "@librehr/contracts";
import { apiClient } from "@/lib/api-client";

/**
 * Self-service edit of preferred name, phone and address (EMP-002). Mount
 * with `key={employee.id}` so the form starts from that employee's values.
 */
export function SelfServiceDialog({
  employee,
  onSaved,
}: {
  employee: EmployeeProfile;
  onSaved: (employee: EmployeeProfile) => void;
}) {
  const tProfile = useTranslations("people.profile");
  const tCommon = useTranslations("common");
  const [selfEditOpen, setSelfEditOpen] = React.useState(false);
  const [selfPreferredName, setSelfPreferredName] = React.useState(
    employee.preferredName ?? "",
  );
  const [selfPhone, setSelfPhone] = React.useState(employee.phone ?? "");
  const [selfAddress, setSelfAddress] = React.useState(employee.address ?? "");
  const [selfSubmitting, setSelfSubmitting] = React.useState(false);
  const [selfError, setSelfError] = React.useState(false);

  const handleSelfServiceSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSelfSubmitting(true);
    setSelfError(false);
    try {
      const updated = await apiClient.selfServiceUpdate(employee.id, {
        preferredName: selfPreferredName || null,
        phone: selfPhone || null,
        address: selfAddress || null,
      });
      onSaved(updated);
      setSelfEditOpen(false);
    } catch {
      setSelfError(true);
    } finally {
      setSelfSubmitting(false);
    }
  };

  return (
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
  );
}
