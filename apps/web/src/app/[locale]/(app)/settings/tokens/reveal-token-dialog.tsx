// One-time reveal of a freshly created token, with a copy button.
"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { Copy, Check, AlertCircle, Shield } from "lucide-react";
import {
  Button,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@librehr/ui";

export function RevealTokenDialog({
  open,
  onOpenChange,
  token,
  copied,
  onCopiedChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  token: string;
  copied: boolean;
  onCopiedChange: (copied: boolean) => void;
}) {
  const t = useTranslations("tokens");

  const handleCopy = async () => {
    if (!token) return;
    try {
      await navigator.clipboard.writeText(token);
      onCopiedChange(true);
      setTimeout(() => onCopiedChange(false), 2000);
    } catch {
      // fallback
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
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
              {token}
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
          <Button onClick={() => onOpenChange(false)}>{t("done")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
