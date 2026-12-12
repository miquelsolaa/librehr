"use client";

// Shows the redirect URI to register at the identity provider, with copy.
import * as React from "react";
import { useTranslations } from "next-intl";
import { Globe, Check, Copy } from "lucide-react";
import { Button } from "@librehr/ui";

export function SsoCallbackCard({ callbackUrl }: { callbackUrl: string }) {
  const t = useTranslations("settings");
  const tCommon = useTranslations("common");
  const [copiedCallback, setCopiedCallback] = React.useState(false);

  const copyCallbackUrl = () => {
    navigator.clipboard.writeText(callbackUrl);
    setCopiedCallback(true);
    setTimeout(() => setCopiedCallback(false), 2000);
  };

  return (
    <div className="rounded-card border border-border bg-surface p-6 space-y-4">
      <div className="flex items-center gap-3">
        <div className="flex h-10 w-10 items-center justify-center rounded-input bg-primary/10">
          <Globe className="h-5 w-5 text-primary" />
        </div>
        <div>
          <h2 className="text-base font-semibold text-foreground">
            {t("ssoRedirectUriTitle")}
          </h2>
          <p className="text-xs text-muted-foreground">
            {t("ssoRedirectUriSubtitle")}
          </p>
        </div>
      </div>

      <p className="text-xs text-muted-foreground leading-relaxed">
        {t("ssoRedirectUriNotice")}
      </p>

      <div className="rounded-input border border-border bg-background p-3 flex items-center justify-between gap-2">
        <code className="text-xs font-mono break-all text-foreground select-all">
          {callbackUrl}
        </code>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={copyCallbackUrl}
          className="h-8 shrink-0 text-xs flex items-center gap-1"
        >
          {copiedCallback ? (
            <>
              <Check className="h-3.5 w-3.5 text-success" />
              {tCommon("copied")}
            </>
          ) : (
            <>
              <Copy className="h-3.5 w-3.5" />
              {tCommon("copy")}
            </>
          )}
        </Button>
      </div>
    </div>
  );
}
