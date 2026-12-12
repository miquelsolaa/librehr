"use client";

import * as React from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { Webhook, Loader2, ChevronLeft } from "lucide-react";
import { Button, PageHeader, ConfirmDialog } from "@librehr/ui";
import { apiClient } from "../../../../../lib/api-client.js";
import type { WebhookItem } from "@librehr/contracts";
import {
  CreateWebhookDialog,
  type NewWebhookInput,
} from "./create-webhook-dialog";
import { WebhookCard, type WebhookTestState } from "./webhook-card";

export default function WebhooksSettingsPage() {
  const params = useParams();
  const locale = (params?.["locale"] as string) ?? "es";
  const t = useTranslations("webhooks");
  const tNav = useTranslations("nav");
  const tCommon = useTranslations("common");
  const tSettings = useTranslations("settings");

  const [webhooks, setWebhooks] = React.useState<WebhookItem[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [loadError, setLoadError] = React.useState(false);
  const [actionError, setActionError] = React.useState(false);

  // Modal create state
  const [createOpen, setCreateOpen] = React.useState(false);

  // Test ping state
  const [testResults, setTestResults] = React.useState<
    Record<string, WebhookTestState>
  >({});

  // Secret copied state
  const [copiedSecretId, setCopiedSecretId] = React.useState<string | null>(
    null,
  );

  const loadWebhooks = React.useCallback(async () => {
    try {
      setLoading(true);
      setLoadError(false);
      const res = await apiClient.listWebhooks();
      setWebhooks(res);
    } catch {
      setWebhooks([]);
      setLoadError(true);
    } finally {
      setLoading(false);
    }
  }, []);

  React.useEffect(() => {
    loadWebhooks();
  }, [loadWebhooks]);

  const handleCreate = async (input: NewWebhookInput): Promise<boolean> => {
    setActionError(false);
    try {
      const res = await apiClient.createWebhook({
        ...input,
        enabled: true,
      });
      setWebhooks((prev) => [res, ...prev]);
      return true;
    } catch {
      setActionError(true);
      return false;
    }
  };

  const [pendingDelete, setPendingDelete] = React.useState<WebhookItem | null>(
    null,
  );

  const handleDelete = async (id: string) => {
    setActionError(false);
    try {
      await apiClient.deleteWebhook(id);
      setWebhooks((prev) => prev.filter((w) => w.id !== id));
    } catch {
      setActionError(true);
    }
  };

  const handleSendTestPing = async (id: string) => {
    setTestResults((prev) => ({
      ...prev,
      [id]: { testing: true },
    }));

    try {
      const result = await apiClient.testWebhook(id);
      setTestResults((prev) => ({
        ...prev,
        [id]: {
          testing: false,
          result: {
            success: result.success,
            statusCode: result.statusCode,
            durationMs: result.durationMs,
            error: result.error ?? null,
          },
        },
      }));

      // Update delivery status in local state
      setWebhooks((prev) =>
        prev.map((w) =>
          w.id === id
            ? {
                ...w,
                lastDeliveryStatus: result.statusCode,
                lastDeliveredAt: new Date(),
              }
            : w,
        ),
      );
    } catch {
      setTestResults((prev) => ({
        ...prev,
        [id]: {
          testing: false,
          result: {
            success: false,
            statusCode: 0,
            durationMs: 0,
            error: null,
          },
        },
      }));
    }
  };

  const handleCopySecret = (id: string, secret: string) => {
    void navigator.clipboard.writeText(secret);
    setCopiedSecretId(id);
    setTimeout(() => setCopiedSecretId(null), 2000);
  };

  return (
    <div className="space-y-6">
      {/* Navigation Header */}
      <PageHeader
        breadcrumb={
          <Link
            href={`/${locale}/settings`}
            className="inline-flex items-center gap-1 rounded-input text-muted-foreground hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-focus-ring"
          >
            <ChevronLeft className="h-4 w-4" aria-hidden="true" />
            {tNav("settings")}
          </Link>
        }
        title={t("title")}
        description={t("subtitle")}
        actions={
          <CreateWebhookDialog
            open={createOpen}
            onOpenChange={setCreateOpen}
            actionError={actionError}
            onCreate={handleCreate}
          />
        }
      />

      {actionError && !createOpen && (
        <p role="alert" className="text-sm text-danger">
          {tSettings("actionError")}
        </p>
      )}

      {/* Webhooks Listing */}
      {loading ? (
        <div role="status" className="flex justify-center p-12">
          <Loader2
            className="h-8 w-8 animate-spin text-muted-foreground"
            aria-hidden="true"
          />
          <span className="sr-only">{tCommon("loading")}</span>
        </div>
      ) : loadError ? (
        <div role="alert" className="space-y-3 p-8 text-center text-sm">
          <p>{tSettings("loadError")}</p>
          <Button variant="outline" onClick={() => void loadWebhooks()}>
            {tSettings("retry")}
          </Button>
        </div>
      ) : webhooks.length === 0 ? (
        <div className="rounded-card border border-border bg-surface p-12 text-center">
          <Webhook
            className="mx-auto h-12 w-12 text-muted-foreground/50 mb-3"
            aria-hidden="true"
          />
          <p className="text-sm text-muted-foreground">{t("noWebhooks")}</p>
        </div>
      ) : (
        <div className="space-y-4">
          {webhooks.map((hook) => {
            const testInfo = testResults[hook.id];
            const isCopied = copiedSecretId === hook.id;

            return (
              <WebhookCard
                key={hook.id}
                hook={hook}
                testInfo={testInfo}
                isCopied={isCopied}
                onTest={() => handleSendTestPing(hook.id)}
                onDelete={() => setPendingDelete(hook)}
                onCopySecret={(secret) => handleCopySecret(hook.id, secret)}
              />
            );
          })}
        </div>
      )}
      <ConfirmDialog
        open={pendingDelete !== null}
        onOpenChange={(open) => {
          if (!open) setPendingDelete(null);
        }}
        title={t("deleteConfirm")}
        description={pendingDelete?.name ?? ""}
        onConfirm={() => {
          if (pendingDelete) void handleDelete(pendingDelete.id);
        }}
      />
    </div>
  );
}
