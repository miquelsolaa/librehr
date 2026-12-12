"use client";

import * as React from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { ChevronLeft } from "lucide-react";
import { PageHeader } from "@librehr/ui";
import { apiClient } from "../../../../../lib/api-client.js";
import type { PersonalAccessTokenItem } from "@librehr/contracts";
import { CreateTokenDialog } from "./create-token-dialog";
import { RevealTokenDialog } from "./reveal-token-dialog";
import { TokenList } from "./token-list";

export default function TokensSettingsPage() {
  const params = useParams();
  const locale = (params?.["locale"] as string) ?? "es";
  const t = useTranslations("tokens");
  const tNav = useTranslations("nav");

  const [tokens, setTokens] = React.useState<PersonalAccessTokenItem[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [loadError, setLoadError] = React.useState(false);
  const [revokeError, setRevokeError] = React.useState(false);

  const [createOpen, setCreateOpen] = React.useState(false);

  // Reveal token dialog state
  const [revealOpen, setRevealOpen] = React.useState(false);
  const [revealedToken, setRevealedToken] = React.useState<string>("");
  const [copied, setCopied] = React.useState(false);

  const loadTokens = React.useCallback(async () => {
    try {
      setLoading(true);
      const res = await apiClient.listTokens();
      setTokens(res);
      setLoadError(false);
    } catch {
      // An empty list here would wrongly suggest no token can reach the API.
      setTokens([]);
      setLoadError(true);
    } finally {
      setLoading(false);
    }
  }, []);

  React.useEffect(() => {
    loadTokens();
  }, [loadTokens]);

  const handleRevoke = async (id: string) => {
    setRevokeError(false);
    try {
      await apiClient.revokeToken(id);
      loadTokens();
    } catch {
      // A token that still works must not look revoked.
      setRevokeError(true);
    }
  };

  return (
    <div className="space-y-6">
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
          <CreateTokenDialog
            open={createOpen}
            onOpenChange={setCreateOpen}
            create={(input) => apiClient.createToken(input)}
            onCreated={(plainToken) => {
              // Show revealed token modal
              setRevealedToken(plainToken);
              setRevealOpen(true);
              setCopied(false);

              loadTokens();
            }}
          />
        }
      />

      <RevealTokenDialog
        open={revealOpen}
        onOpenChange={setRevealOpen}
        token={revealedToken}
        copied={copied}
        onCopiedChange={setCopied}
      />

      {revokeError && (
        <p role="alert" className="text-sm text-danger">
          {t("revokeError")}
        </p>
      )}

      <TokenList
        tokens={tokens}
        loading={loading}
        loadError={loadError}
        locale={locale}
        onRetry={() => void loadTokens()}
        onRevoke={(id) => void handleRevoke(id)}
      />
    </div>
  );
}
