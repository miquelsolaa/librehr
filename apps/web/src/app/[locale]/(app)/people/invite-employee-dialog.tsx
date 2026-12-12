import * as React from "react";
import { useTranslations } from "next-intl";
import { UserPlus } from "lucide-react";
import {
  Button,
  Input,
  Dialog,
  DialogTrigger,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@librehr/ui";
import type { Department } from "@librehr/contracts";
import { getApiClient } from "@/lib/api-client";
import { getStoredSession } from "@/lib/auth";

type InviteRole = "employee" | "manager" | "admin" | "kiosk";

export function InviteEmployeeDialog({
  departments,
}: {
  departments: Department[];
}) {
  const t = useTranslations("people");
  const tCommon = useTranslations("common");
  const tInvites = useTranslations("invitations");

  // Invite modal state
  const [inviteOpen, setInviteOpen] = React.useState(false);
  const [inviteEmail, setInviteEmail] = React.useState("");
  const [inviteRole, setInviteRole] = React.useState<InviteRole>("employee");
  // TIM-010: a kiosk is a device account. Like an inspector it has no
  // department and its access always has a last day.
  const isKiosk = inviteRole === "kiosk";
  const [inviteUntil, setInviteUntil] = React.useState("");
  // ORG-007: every invited employee gets a primary department.
  const [inviteDept, setInviteDept] = React.useState("");
  const [inviteSending, setInviteSending] = React.useState(false);
  const [inviteSuccess, setInviteSuccess] = React.useState(false);
  const [inviteError, setInviteError] = React.useState("");

  const handleSendInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    setInviteSending(true);
    setInviteError("");
    try {
      const session = getStoredSession();
      if (!session) throw new Error("Session unavailable");
      await getApiClient().createInvitation(
        isKiosk
          ? { email: inviteEmail, role: inviteRole, accessUntil: inviteUntil }
          : { email: inviteEmail, role: inviteRole, departmentId: inviteDept },
      );
      setInviteSuccess(true);
      setTimeout(() => {
        setInviteOpen(false);
        setInviteSuccess(false);
        setInviteEmail("");
        setInviteDept("");
        setInviteUntil("");
      }, 1500);
    } catch {
      setInviteError(t("inviteError"));
    } finally {
      setInviteSending(false);
    }
  };

  return (
    <Dialog open={inviteOpen} onOpenChange={setInviteOpen}>
      <DialogTrigger asChild>
        <Button className="gap-2">
          <UserPlus className="h-4 w-4" />
          <span>{t("inviteEmployee")}</span>
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{tInvites("dialogTitle")}</DialogTitle>
          <DialogDescription>{tInvites("dialogDescription")}</DialogDescription>
        </DialogHeader>

        {inviteSuccess ? (
          <div className="rounded-card bg-success/10 p-4 text-center text-sm font-medium text-success">
            {tInvites("inviteSent")}
          </div>
        ) : (
          <form onSubmit={handleSendInvite} className="space-y-4">
            {inviteError && (
              <div className="rounded-card bg-danger/10 p-3 text-sm text-danger">
                {inviteError}
              </div>
            )}
            <div className="space-y-1.5">
              <label
                htmlFor="invite-email"
                className="text-xs font-medium text-foreground"
              >
                {tInvites("emailLabel")}
              </label>
              <Input
                id="invite-email"
                type="email"
                required
                placeholder={tInvites("emailPlaceholder")}
                value={inviteEmail}
                onChange={(e) => setInviteEmail(e.target.value)}
              />
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="invite-role"
                className="text-xs font-medium text-foreground"
              >
                {tInvites("roleLabel")}
              </label>
              <select
                id="invite-role"
                className="flex h-10 w-full rounded-input border border-border bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-focus-ring"
                value={inviteRole}
                onChange={(e) => setInviteRole(e.target.value as InviteRole)}
              >
                <option value="employee">{tInvites("roleEmployee")}</option>
                <option value="manager">{tInvites("roleManager")}</option>
                <option value="admin">{tInvites("roleAdmin")}</option>
                <option value="kiosk">{tInvites("roleKiosk")}</option>
              </select>
            </div>

            {isKiosk ? (
              <div className="space-y-1.5">
                <label
                  htmlFor="invite-access-until"
                  className="text-xs font-medium text-foreground"
                >
                  {tInvites("kioskAccessUntilLabel")}
                </label>
                <Input
                  id="invite-access-until"
                  type="date"
                  required
                  aria-describedby="invite-access-until-hint"
                  value={inviteUntil}
                  onChange={(e) => setInviteUntil(e.target.value)}
                />
                <p
                  id="invite-access-until-hint"
                  className="text-xs text-muted-foreground"
                >
                  {tInvites("kioskAccessUntilHint")}
                </p>
              </div>
            ) : (
              <div className="space-y-1.5">
                <label
                  htmlFor="invite-department"
                  className="text-xs font-medium text-foreground"
                >
                  {tInvites("departmentLabel")}
                </label>
                <select
                  id="invite-department"
                  required
                  className="flex h-10 w-full rounded-input border border-border bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-focus-ring"
                  value={inviteDept}
                  onChange={(e) => setInviteDept(e.target.value)}
                >
                  <option value="">{tInvites("departmentPlaceholder")}</option>
                  {departments.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setInviteOpen(false)}
              >
                {tCommon("cancel")}
              </Button>
              <Button type="submit" disabled={inviteSending}>
                {inviteSending ? tCommon("loading") : tInvites("sendInvite")}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
