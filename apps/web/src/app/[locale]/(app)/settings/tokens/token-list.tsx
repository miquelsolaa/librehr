// The personal access token list (loading, error, empty and rows).
import { useTranslations } from "next-intl";
import { KeyRound, Trash2, Clock } from "lucide-react";
import { Badge, Button } from "@librehr/ui";
import type { PersonalAccessTokenItem } from "@librehr/contracts";
import { LoadError } from "@/components/load-error";
import { useScopeLabel } from "./use-scope-label";

export function TokenList({
  tokens,
  loading,
  loadError,
  locale,
  onRetry,
  onRevoke,
}: {
  tokens: PersonalAccessTokenItem[];
  loading: boolean;
  loadError: boolean;
  locale: string;
  onRetry: () => void;
  onRevoke: (id: string) => void;
}) {
  const t = useTranslations("tokens");
  const tCommon = useTranslations("common");
  const scopeLabel = useScopeLabel();

  return (
    <div className="rounded-card border border-border bg-surface divide-y divide-border">
      {loading ? (
        <div className="p-8 text-center text-sm text-muted-foreground">
          {tCommon("loading")}
        </div>
      ) : loadError ? (
        <LoadError
          message={t("loadError")}
          retryLabel={t("retry")}
          onRetry={onRetry}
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
                onClick={() => onRevoke(token.id)}
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>{t("revoke")}</span>
              </Button>
            </div>
          </div>
        ))
      )}
    </div>
  );
}
