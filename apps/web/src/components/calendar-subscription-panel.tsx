"use client";

// LEA-009: the signed-in person's private calendar subscription link.
import * as React from "react";
import { useTranslations } from "next-intl";
import { Button, Input } from "@librehr/ui";
import type { CalendarSubscription } from "@librehr/contracts";
import { apiUrl, getApiClient } from "@/lib/api-client";
import { formatDateTime } from "@/lib/format";
import { statusOf } from "@/lib/problem";
import { LoadError } from "@/components/load-error";

type State =
  | { kind: "loading" }
  | { kind: "failed" }
  | { kind: "hidden" }
  | { kind: "ready"; subscription: CalendarSubscription };

export function CalendarSubscriptionPanel({ locale }: { locale: string }) {
  const t = useTranslations("calendarSubscription");
  const [state, setState] = React.useState<State>({ kind: "loading" });
  const [link, setLink] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [notice, setNotice] = React.useState<"revoked" | "failed" | null>(null);
  const [copied, setCopied] = React.useState(false);
  const linkId = React.useId();

  const load = React.useCallback(async () => {
    setState({ kind: "loading" });
    try {
      const subscription = await getApiClient().getCalendarSubscription();
      setState({ kind: "ready", subscription });
    } catch (err) {
      // A role without calendar access has nothing to subscribe to.
      setState(statusOf(err) === 403 ? { kind: "hidden" } : { kind: "failed" });
    }
  }, []);

  React.useEffect(() => {
    void load();
  }, [load]);

  const act = async (action: "create" | "revoke") => {
    setBusy(true);
    setNotice(null);
    setCopied(false);
    try {
      const client = getApiClient();
      if (action === "create") {
        const created = await client.createCalendarSubscription();
        setLink(apiUrl(created.path));
      } else {
        await client.revokeCalendarSubscription();
        setLink(null);
        setNotice("revoked");
      }
      setState({
        kind: "ready",
        subscription: await client.getCalendarSubscription(),
      });
    } catch {
      setNotice("failed");
    } finally {
      setBusy(false);
    }
  };

  const copy = async () => {
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
    } catch {
      // The field stays selectable for a manual copy.
    }
  };

  if (state.kind === "hidden") return null;

  return (
    <section
      aria-labelledby="calendar-subscription-title"
      className="space-y-3 rounded-card border border-border bg-surface p-4"
    >
      <h2
        id="calendar-subscription-title"
        className="text-base font-semibold text-foreground"
      >
        {t("title")}
      </h2>
      <p className="text-sm text-muted-foreground">{t("description")}</p>

      {state.kind === "failed" && (
        <LoadError
          message={t("loadError")}
          retryLabel={t("retry")}
          onRetry={() => void load()}
        />
      )}

      {state.kind === "ready" && (
        <>
          <p className="text-sm text-foreground">
            {state.subscription.active && state.subscription.createdAt
              ? t("active", {
                  created: formatDateTime(state.subscription.createdAt, locale),
                  used: state.subscription.lastUsedAt
                    ? formatDateTime(state.subscription.lastUsedAt, locale)
                    : t("neverUsed"),
                })
              : t("none")}
          </p>

          {link && (
            <div className="space-y-1.5">
              <label
                htmlFor={linkId}
                className="block text-sm font-medium text-foreground"
              >
                {t("linkLabel")}
              </label>
              <div className="flex flex-col gap-2 sm:flex-row">
                <Input
                  id={linkId}
                  readOnly
                  value={link}
                  onFocus={(e) => e.currentTarget.select()}
                  className="font-mono text-xs"
                />
                <Button variant="outline" onClick={() => void copy()}>
                  {copied ? t("copied") : t("copy")}
                </Button>
              </div>
              <p className="text-xs text-warning">{t("linkShownOnce")}</p>
            </div>
          )}

          <div className="flex flex-wrap gap-2">
            <Button disabled={busy} onClick={() => void act("create")}>
              {state.subscription.active ? t("regenerate") : t("create")}
            </Button>
            {state.subscription.active && (
              <Button
                variant="outline"
                disabled={busy}
                onClick={() => void act("revoke")}
              >
                {t("revoke")}
              </Button>
            )}
          </div>
          {state.subscription.active && !link && (
            <p className="text-xs text-muted-foreground">
              {t("regenerateHint")}
            </p>
          )}
        </>
      )}

      {notice && (
        <p
          role={notice === "failed" ? "alert" : "status"}
          className={
            notice === "failed" ? "text-sm text-danger" : "text-sm text-success"
          }
        >
          {notice === "failed" ? t("actionFailed") : t("revoked")}
        </p>
      )}
    </section>
  );
}
