"use client";

// One webhook row: status badges, test ping, delete, events and one-time secret.
import { useTranslations } from "next-intl";
import {
  Trash2,
  Copy,
  Check,
  Send,
  Loader2,
  CheckCircle2,
  AlertCircle,
} from "lucide-react";
import { Button, Badge } from "@librehr/ui";
import type { WebhookItem } from "@librehr/contracts";
import {
  isLabelledWebhookEvent,
  WEBHOOK_EVENT_LABEL_KEYS,
} from "./event-labels";

export interface WebhookTestState {
  testing: boolean;
  result?:
    | {
        success: boolean;
        statusCode: number;
        durationMs: number;
        error?: string | null | undefined;
      }
    | undefined;
}

export function WebhookCard({
  hook,
  testInfo,
  isCopied,
  onTest,
  onDelete,
  onCopySecret,
}: {
  hook: WebhookItem;
  testInfo: WebhookTestState | undefined;
  isCopied: boolean;
  onTest: () => void;
  onDelete: () => void;
  onCopySecret: (secret: string) => void;
}) {
  const t = useTranslations("webhooks");
  const tCommon = useTranslations("common");
  return (
    <div
      key={hook.id}
      className="rounded-card border border-border bg-surface p-5 space-y-4"
    >
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <h2 className="text-base font-semibold text-foreground">
              {hook.name}
            </h2>
            <Badge variant={hook.enabled ? "default" : "secondary"}>
              {hook.enabled ? t("enabled") : t("disabled")}
            </Badge>
            {hook.lastDeliveryStatus != null && (
              <Badge
                variant={
                  hook.lastDeliveryStatus >= 200 &&
                  hook.lastDeliveryStatus < 300
                    ? "outline"
                    : "danger"
                }
                className="text-xs"
              >
                HTTP {hook.lastDeliveryStatus}
              </Badge>
            )}
          </div>
          <p className="text-xs font-mono text-muted-foreground break-all">
            {hook.url}
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Button
            size="sm"
            variant="outline"
            className="gap-1.5 text-xs"
            disabled={testInfo?.testing}
            onClick={onTest}
          >
            {testInfo?.testing ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                {t("testing")}
              </>
            ) : (
              <>
                <Send className="h-3.5 w-3.5" />
                {t("testPing")}
              </>
            )}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="text-danger hover:bg-danger/10"
            onClick={onDelete}
            aria-label={t("deleteWebhook", { name: hook.name })}
          >
            <Trash2 className="h-4 w-4" aria-hidden="true" />
          </Button>
        </div>
      </div>

      {/* Test Result Pill */}
      {testInfo?.result && (
        <div
          className={`flex items-center gap-2 p-3 rounded-input text-xs ${
            testInfo.result.success
              ? "bg-success/10 text-success border border-success/20"
              : "bg-danger/10 text-danger border border-danger/20"
          }`}
        >
          {testInfo.result.success ? (
            <CheckCircle2 className="h-4 w-4 shrink-0" />
          ) : (
            <AlertCircle className="h-4 w-4 shrink-0" />
          )}
          <span>
            {testInfo.result.success
              ? t("testSuccess", {
                  statusCode: testInfo.result.statusCode,
                  durationMs: testInfo.result.durationMs,
                })
              : t("testError", {
                  error:
                    testInfo.result.error ??
                    (testInfo.result.statusCode > 0
                      ? `HTTP ${testInfo.result.statusCode}`
                      : t("networkError")),
                })}
          </span>
        </div>
      )}

      {/* Subscribed Events & Secret */}
      <div className="pt-2 border-t border-border flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-muted-foreground mr-1">
            {t("eventsLabel")}:
          </span>
          {(Array.isArray(hook.events)
            ? hook.events
            : typeof hook.events === "string"
              ? (() => {
                  try {
                    const parsed = JSON.parse(hook.events);
                    return Array.isArray(parsed) ? parsed : [];
                  } catch {
                    return [];
                  }
                })()
              : []
          ).map((ev: string) => (
            <span
              key={ev}
              title={ev}
              className="px-2 py-0.5 rounded-full bg-surface-raised border border-border text-xs text-foreground"
            >
              {isLabelledWebhookEvent(ev)
                ? t(WEBHOOK_EVENT_LABEL_KEYS[ev])
                : ev}
            </span>
          ))}
        </div>

        {/* The API returns the secret only right after creation
            or rotation, so it can be copied once. */}
        {hook.secret && (
          <div className="flex items-center gap-2">
            <span className="text-muted-foreground">{t("secret")}:</span>
            <code className="bg-surface-raised px-2 py-0.5 rounded-sm border border-border font-mono text-xs text-muted-foreground">
              {hook.secret.slice(0, 10)}...
            </code>
            <button
              type="button"
              onClick={() => onCopySecret(hook.secret ?? "")}
              className="text-muted-foreground hover:text-foreground transition-colors"
              title={t("copySecret")}
              aria-label={isCopied ? tCommon("copied") : t("copySecret")}
            >
              {isCopied ? (
                <Check
                  className="h-3.5 w-3.5 text-success"
                  aria-hidden="true"
                />
              ) : (
                <Copy className="h-3.5 w-3.5" aria-hidden="true" />
              )}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
