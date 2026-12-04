"use client";

import * as React from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useTranslations } from "next-intl";
import {
  KeyRound,
  Plus,
  Copy,
  Check,
  Trash2,
  AlertCircle,
  Clock,
  Shield,
  ChevronLeft,
} from "lucide-react";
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
  Badge,
  PageHeader,
} from "@librehr/ui";
import { apiClient } from "../../../../../lib/api-client.js";
import { LoadError } from "@/components/load-error";
import type {
  PersonalAccessTokenItem,
  PersonalAccessTokenScope,
} from "@librehr/contracts";

export default function TokensSettingsPage() {
  const params = useParams();
  const locale = (params?.["locale"] as string) ?? "es";
  const t = useTranslations("tokens");
  const tCommon = useTranslations("common");
  const tNav = useTranslations("nav");

  const scopeLabel = (scope: string): string => {
    switch (scope) {
      case "read":
        return t("scopeRead");
      case "write":
        return t("scopeWrite");
      case "admin":
        return t("scopeAdmin");
      default:
        return scope;
    }
  };

  const [tokens, setTokens] = React.useState<PersonalAccessTokenItem[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [loadError, setLoadError] = React.useState(false);
  const [createError, setCreateError] = React.useState(false);
  const [revokeError, setRevokeError] = React.useState(false);

  // Create token dialog state
  const [createOpen, setCreateOpen] = React.useState(false);
  const [name, setName] = React.useState("");
  const [scopes, setScopes] = React.useState<PersonalAccessTokenScope[]>([
    "read",
  ]);
  const [expiresInDays, setExpiresInDays] = React.useState<number>(30);
  const [submitting, setSubmitting] = React.useState(false);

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

  const toggleScope = (scope: PersonalAccessTokenScope) => {
    setScopes((prev) =>
      prev.includes(scope) ? prev.filter((s) => s !== scope) : [...prev, scope],
    );
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (scopes.length === 0) return;
    setSubmitting(true);
    setCreateError(false);
    try {
      const res = await apiClient.createToken({
        name,
        scopes,
        expiresInDays: expiresInDays > 0 ? expiresInDays : undefined,
      });
      setName("");
      setScopes(["read"]);
      setExpiresInDays(30);
      setCreateOpen(false);

      // Show revealed token modal
      setRevealedToken(res.plainToken);
      setRevealOpen(true);
      setCopied(false);

      loadTokens();
    } catch {
      // Keep the dialog and its values so the person can try again.
      setCreateError(true);
    } finally {
      setSubmitting(false);
    }
  };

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

  const handleCopy = async () => {
    if (!revealedToken) return;
    try {
      await navigator.clipboard.writeText(revealedToken);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // fallback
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
          <Dialog
            open={createOpen}
            onOpenChange={(open) => {
              setCreateOpen(open);
              setCreateError(false);
            }}
          >
            <DialogTrigger asChild>
              <Button className="gap-2">
                <Plus className="h-4 w-4" />
                <span>{t("createToken")}</span>
              </Button>
            </DialogTrigger>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>{t("createToken")}</DialogTitle>
                <DialogDescription>{t("createDescription")}</DialogDescription>
              </DialogHeader>

              <form onSubmit={handleCreate} className="space-y-4">
                <div className="space-y-1.5">
                  <label
                    htmlFor="token-name"
                    className="text-xs font-medium text-foreground"
                  >
                    {t("tokenName")}
                  </label>
                  <Input
                    id="token-name"
                    required
                    placeholder={t("namePlaceholder")}
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                  />
                </div>

                <div className="space-y-1.5">
                  <span className="text-xs font-medium text-foreground">
                    {t("tokenScopes")}
                  </span>
                  <div className="grid grid-cols-3 gap-2 pt-1">
                    {(["read", "write", "admin"] as const).map((sc) => (
                      <button
                        key={sc}
                        type="button"
                        onClick={() => toggleScope(sc)}
                        aria-pressed={scopes.includes(sc)}
                        className={`flex items-center justify-between rounded-md border p-2 text-xs font-medium transition-colors ${
                          scopes.includes(sc)
                            ? "border-primary bg-primary/10 text-primary"
                            : "border-border bg-background text-muted-foreground hover:text-foreground"
                        }`}
                      >
                        <span>{scopeLabel(sc)}</span>
                        {scopes.includes(sc) && (
                          <Check className="h-3.5 w-3.5" aria-hidden="true" />
                        )}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label
                    htmlFor="token-expires"
                    className="text-xs font-medium text-foreground"
                  >
                    {t("expiresIn")}
                  </label>
                  <select
                    id="token-expires"
                    className="flex h-10 w-full rounded-input border border-border bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-focus-ring"
                    value={expiresInDays}
                    onChange={(e) => setExpiresInDays(Number(e.target.value))}
                  >
                    {[30, 60, 90].map((days) => (
                      <option key={days} value={days}>
                        {t("expiresDays", { days })}
                      </option>
                    ))}
                    <option value={365}>{t("expiresYear")}</option>
                    <option value={0}>{t("expiresNever")}</option>
                  </select>
                </div>

                {createError && (
                  <p role="alert" className="text-sm text-danger">
                    {t("createError")}
                  </p>
                )}

                <DialogFooter>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => setCreateOpen(false)}
                  >
                    {tCommon("cancel")}
                  </Button>
                  <Button
                    type="submit"
                    disabled={submitting || scopes.length === 0}
                  >
                    {submitting ? tCommon("loading") : t("generate")}
                  </Button>
                </DialogFooter>
              </form>
            </DialogContent>
          </Dialog>
        }
      />

      {/* One-time Reveal Dialog */}
      <Dialog open={revealOpen} onOpenChange={setRevealOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-foreground">
              <Shield className="h-5 w-5 text-success" aria-hidden="true" />
              <span>{t("createdTitle")}</span>
            </DialogTitle>
            <DialogDescription className="text-warning font-medium">
              {t("revealedNotice")}
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3 pt-2">
            <div className="flex items-center gap-2 rounded-md border border-border bg-surface-raised p-3">
              <code className="flex-1 font-mono text-sm break-all select-all text-foreground">
                {revealedToken}
              </code>
              <Button
                size="sm"
                variant="outline"
                onClick={handleCopy}
                className="shrink-0 gap-1.5"
              >
                {copied ? (
                  <>
                    <Check className="h-3.5 w-3.5 text-success" />
                    <span>{t("copied")}</span>
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5" />
                    <span>{t("copy")}</span>
                  </>
                )}
              </Button>
            </div>
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <AlertCircle className="h-3.5 w-3.5 text-muted-foreground" />
              <span>
                {t("headerHint")} <code>Authorization: Bearer lhr_...</code>
              </span>
            </div>
          </div>

          <DialogFooter>
            <Button onClick={() => setRevealOpen(false)}>{t("done")}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {revokeError && (
        <p role="alert" className="text-sm text-danger">
          {t("revokeError")}
        </p>
      )}

      {/* Tokens List */}
      <div className="rounded-card border border-border bg-surface divide-y divide-border">
        {loading ? (
          <div className="p-8 text-center text-sm text-muted-foreground">
            {tCommon("loading")}
          </div>
        ) : loadError ? (
          <LoadError
            message={t("loadError")}
            retryLabel={t("retry")}
            onRetry={() => void loadTokens()}
          />
        ) : tokens.length === 0 ? (
          <div className="p-8 text-center text-sm text-muted-foreground">
            {t("noTokens")}
          </div>
        ) : (
          tokens.map((token) => (
            <div
              key={token.id}
              className="flex flex-col sm:flex-row sm:items-center sm:justify-between p-4 gap-4"
            >
              <div className="flex items-start sm:items-center gap-3">
                <div className="flex h-9 w-9 items-center justify-center rounded-input bg-primary/10 text-primary shrink-0 mt-0.5 sm:mt-0">
                  <KeyRound className="h-4 w-4" />
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <h3 className="text-sm font-semibold text-foreground">
                      {token.name}
                    </h3>
                    <code className="text-xs bg-surface-raised px-1.5 py-0.5 rounded-sm text-muted-foreground font-mono">
                      {token.prefix}...
                    </code>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <div className="flex gap-1">
                      {(Array.isArray(token.scopes)
                        ? token.scopes
                        : typeof token.scopes === "string"
                          ? (() => {
                              try {
                                const parsed = JSON.parse(token.scopes);
                                return Array.isArray(parsed) ? parsed : [];
                              } catch {
                                return [];
                              }
                            })()
                          : []
                      ).map((s: string) => (
                        <Badge
                          key={s}
                          variant="outline"
                          className="text-xs px-1.5 py-0"
                        >
                          {scopeLabel(s)}
                        </Badge>
                      ))}
                    </div>
                    <span className="text-xs text-muted-foreground">
                      &middot;
                    </span>
                    <span className="text-xs text-muted-foreground flex items-center gap-1">
                      <Clock className="h-3 w-3" />
                      {token.lastUsedAt
                        ? t("lastUsedOn", {
                            date: new Date(token.lastUsedAt).toLocaleDateString(
                              locale,
                            ),
                          })
                        : t("neverUsed")}
                    </span>
                    {token.expiresAt && (
                      <>
                        <span className="text-xs text-muted-foreground">
                          &middot;
                        </span>
                        <span className="text-xs text-muted-foreground">
                          {t("expiresOn", {
                            date: new Date(token.expiresAt).toLocaleDateString(
                              locale,
                            ),
                          })}
                        </span>
                      </>
                    )}
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-2 self-end sm:self-center">
                <Button
                  size="sm"
                  variant="outline"
                  className="text-danger hover:bg-danger/10 hover:text-danger gap-1.5"
                  onClick={() => handleRevoke(token.id)}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>{t("revoke")}</span>
                </Button>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
