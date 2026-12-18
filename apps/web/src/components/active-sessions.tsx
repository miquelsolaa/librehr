"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { LogOut, MonitorX } from "lucide-react";
import type { UserSession } from "@librehr/contracts";
import { Button, ConfirmDialog } from "@librehr/ui";
import { getApiClient } from "@/lib/api-client";
import { clearStoredSession } from "@/lib/auth";
import { formatDateTime } from "@/lib/format";

interface ActiveSessionsProps {
  locale: string;
}

/**
 * AUTH-002: the signed-in user's own sessions, each with an end button, and
 * "sign out everywhere" for all but this one. Ending the current session
 * signs this browser out. The list shows no token
 * or address; the server returns only ids, times and the current flag.
 */
export function ActiveSessions({ locale }: ActiveSessionsProps) {
  const t = useTranslations("settings");
  const tCommon = useTranslations("common");
  const router = useRouter();
  const [sessions, setSessions] = React.useState<UserSession[] | null>(null);
  const [loadFailed, setLoadFailed] = React.useState(false);
  const [target, setTarget] = React.useState<UserSession | null>(null);
  const [confirmOthers, setConfirmOthers] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [status, setStatus] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const opener = React.useRef<HTMLElement | null>(null);
  const heading = React.useRef<HTMLHeadingElement>(null);

  const load = React.useCallback(async () => {
    try {
      const { items } = await getApiClient().listSessions();
      setSessions(items);
      setLoadFailed(false);
    } catch {
      setLoadFailed(true);
    }
  }, []);

  React.useEffect(() => {
    void load();
  }, [load]);

  const handleRevoke = async () => {
    if (!target) return;
    setBusy(true);
    setError(null);
    try {
      await getApiClient().revokeSession(target.id);
      if (target.isCurrent) {
        // The server has ended this session and cleared the cookie.
        clearStoredSession();
        router.push(`/${locale}/sign-in`);
        return;
      }
      setSessions((prev) => prev?.filter((s) => s.id !== target.id) ?? prev);
      setStatus(t("sessionRevoked"));
      setTarget(null);
    } catch {
      setError(t("sessionRevokeError"));
      setTarget(null);
    } finally {
      setBusy(false);
    }
  };

  // AUTH-002 "sign out everywhere": every session but this one.
  const handleRevokeOthers = async () => {
    setBusy(true);
    setError(null);
    try {
      const { revoked } = await getApiClient().revokeOtherSessions();
      setSessions((prev) => prev?.filter((s) => s.isCurrent) ?? prev);
      setStatus(t("sessionsRevokedOthers", { count: revoked }));
    } catch {
      setError(t("sessionsRevokeOthersError"));
    } finally {
      setConfirmOthers(false);
      setBusy(false);
    }
  };

  const hasOthers = sessions?.some((s) => !s.isCurrent) ?? false;

  return (
    <section
      aria-labelledby="active-sessions-heading"
      className="rounded-card border border-border bg-surface p-6 space-y-4"
    >
      <div>
        <h2
          id="active-sessions-heading"
          ref={heading}
          tabIndex={-1}
          className="text-base font-semibold text-foreground focus:outline-hidden focus-visible:ring-2 focus-visible:ring-focus-ring"
        >
          {t("sessionsTitle")}
        </h2>
        <p className="text-xs text-muted-foreground">
          {t("sessionsDescription")}
        </p>
      </div>

      {status && (
        <p role="status" className="text-sm text-success">
          {status}
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}

      {loadFailed ? (
        <p role="alert" className="text-sm text-danger">
          {t("sessionsLoadError")}
        </p>
      ) : sessions === null ? (
        <p className="text-sm text-muted-foreground">{tCommon("loading")}</p>
      ) : sessions.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("sessionsEmpty")}</p>
      ) : (
        <ul className="divide-y divide-border rounded-card border border-border">
          {sessions.map((session) => (
            <li
              key={session.id}
              className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="min-w-0 space-y-1">
                <p className="text-sm font-medium text-foreground">
                  {session.isCurrent
                    ? t("sessionCurrent")
                    : t("sessionStarted", {
                        date: formatDateTime(session.createdAt, locale),
                      })}
                </p>
                <p className="text-xs text-muted-foreground">
                  {t("sessionExpires", {
                    date: formatDateTime(session.expiresAt, locale),
                  })}
                </p>
              </div>
              <Button
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={(e) => {
                  opener.current = e.currentTarget;
                  setStatus(null);
                  setError(null);
                  setTarget(session);
                }}
                aria-label={`${t("sessionRevoke")}: ${
                  session.isCurrent
                    ? t("sessionCurrent")
                    : formatDateTime(session.createdAt, locale)
                }`}
              >
                <MonitorX className="mr-1.5 h-4 w-4" aria-hidden="true" />
                {t("sessionRevoke")}
              </Button>
            </li>
          ))}
        </ul>
      )}

      {hasOthers && (
        <Button
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={(e) => {
            opener.current = e.currentTarget;
            setStatus(null);
            setError(null);
            setConfirmOthers(true);
          }}
        >
          <LogOut className="mr-1.5 h-4 w-4" aria-hidden="true" />
          {t("sessionsRevokeOthers")}
        </Button>
      )}

      <ConfirmDialog
        open={target !== null}
        onOpenChange={(open) => {
          if (!open) setTarget(null);
        }}
        title={t("sessionRevokeTitle")}
        description={
          target?.isCurrent
            ? t("sessionRevokeCurrentDescription")
            : t("sessionRevokeDescription")
        }
        confirmText={t("sessionRevoke")}
        cancelText={tCommon("cancel")}
        onConfirm={handleRevoke}
        isLoading={busy}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (opener.current?.isConnected) opener.current.focus();
          else heading.current?.focus();
        }}
      />
      <ConfirmDialog
        open={confirmOthers}
        onOpenChange={setConfirmOthers}
        title={t("sessionsRevokeOthersTitle")}
        description={t("sessionsRevokeOthersDescription")}
        confirmText={t("sessionsRevokeOthers")}
        cancelText={tCommon("cancel")}
        onConfirm={handleRevokeOthers}
        isLoading={busy}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          // The button is gone once the other sessions are.
          if (opener.current?.isConnected) opener.current.focus();
          else heading.current?.focus();
        }}
      />
    </section>
  );
}
