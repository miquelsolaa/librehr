"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { Eye, EyeOff } from "lucide-react";
import { Input } from "@librehr/ui";

const SELF_HOSTING_GUIDE =
  "https://github.com/miquelsolaa/librehr/blob/main/docs/guides/self-hosting.md#first-run-setup-token";

export interface SetupTokenFieldProps {
  value: string;
  onChange: (value: string) => void;
  invalid: boolean;
}

/**
 * ORG-001: the operator's one-time setup token. Masked like a password by
 * default; the toggle lets the operator check a pasted value.
 */
export function SetupTokenField({
  value,
  onChange,
  invalid,
}: SetupTokenFieldProps) {
  const t = useTranslations("setup");
  const [visible, setVisible] = React.useState(false);

  return (
    <div className="space-y-1.5">
      <label
        htmlFor="setup-token"
        className="text-xs font-medium text-foreground"
      >
        {t("setupToken")}
      </label>
      <div className="flex gap-2">
        <Input
          id="setup-token"
          type={visible ? "text" : "password"}
          autoComplete="off"
          spellCheck={false}
          required
          aria-describedby="setup-token-hint"
          aria-invalid={invalid || undefined}
          className="font-mono"
          value={value}
          onChange={(e) => onChange(e.target.value.trim())}
        />
        <button
          type="button"
          onClick={() => setVisible((v) => !v)}
          aria-pressed={visible}
          aria-controls="setup-token"
          aria-label={t("showSetupToken")}
          className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-input border border-border bg-background text-muted-foreground hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-focus-ring"
        >
          {visible ? (
            <EyeOff className="h-4 w-4" aria-hidden="true" />
          ) : (
            <Eye className="h-4 w-4" aria-hidden="true" />
          )}
        </button>
      </div>
      <p id="setup-token-hint" className="text-xs text-muted-foreground">
        {t("setupTokenHint")}{" "}
        <a
          href={SELF_HOSTING_GUIDE}
          target="_blank"
          rel="noreferrer noopener"
          className="font-medium text-primary underline underline-offset-2"
        >
          {t("setupTokenGuide")}
        </a>
      </p>
    </div>
  );
}
