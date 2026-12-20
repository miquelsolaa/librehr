// "Create token" dialog with its own form state; the page owns the list and
// the one-time reveal.
"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { Plus, Check } from "lucide-react";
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
import type {
  CreatePersonalAccessToken,
  PersonalAccessTokenScope,
} from "@librehr/contracts";
import { NativeSelect } from "@/components/native-select";
import { useScopeLabel } from "./use-scope-label";

export function CreateTokenDialog({
  open,
  onOpenChange,
  create,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  create: (input: CreatePersonalAccessToken) => Promise<{ plainToken: string }>;
  /** Runs once the dialog has reset and closed, with the one-time token. */
  onCreated: (plainToken: string) => void;
}) {
  const t = useTranslations("tokens");
  const tCommon = useTranslations("common");
  const scopeLabel = useScopeLabel();

  const [createError, setCreateError] = React.useState(false);
  const [name, setName] = React.useState("");
  const [scopes, setScopes] = React.useState<PersonalAccessTokenScope[]>([
    "read",
  ]);
  const [expiresInDays, setExpiresInDays] = React.useState<number>(30);
  const [submitting, setSubmitting] = React.useState(false);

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
      const res = await create({
        name,
        scopes,
        expiresInDays: expiresInDays > 0 ? expiresInDays : undefined,
      });
      setName("");
      setScopes(["read"]);
      setExpiresInDays(30);
      onOpenChange(false);
      onCreated(res.plainToken);
    } catch {
      // Keep the dialog and its values so the person can try again.
      setCreateError(true);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        onOpenChange(next);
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
            <NativeSelect
              id="token-expires"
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
            </NativeSelect>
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
              onClick={() => onOpenChange(false)}
            >
              {tCommon("cancel")}
            </Button>
            <Button type="submit" disabled={submitting || scopes.length === 0}>
              {submitting ? tCommon("loading") : t("generate")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
