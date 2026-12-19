// The three forms the sign-in page switches between: two-factor code, SSO
// discovery, and email plus password. State and handlers stay in the page.
"use client";

import * as React from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { Button, Input } from "@librehr/ui";

type Submit = (e: React.FormEvent) => void;

export function TwoFactorForm({
  code,
  onCodeChange,
  isLoading,
  onSubmit,
  onBack,
}: {
  code: string;
  onCodeChange: (value: string) => void;
  isLoading: boolean;
  onSubmit: Submit;
  onBack: () => void;
}) {
  const tAuth = useTranslations("auth");
  const tCommon = useTranslations("common");
  return (
    <form className="mt-6 space-y-4" onSubmit={onSubmit}>
      <div>
        <label
          htmlFor="twoFactorCode"
          className="block text-sm font-medium text-foreground"
        >
          {tAuth("twoFactorCodeLabel")}{" "}
          <span className="text-xs text-muted-foreground">
            {tCommon("required")}
          </span>
        </label>
        <div className="mt-1">
          <Input
            id="twoFactorCode"
            name="twoFactorCode"
            type="text"
            autoComplete="one-time-code"
            required
            autoFocus
            value={code}
            onChange={(e) => onCodeChange(e.target.value)}
            placeholder="123456"
            className="text-center text-xl tabular-nums tracking-widest"
          />
        </div>
        <p className="mt-2 text-xs text-muted-foreground">
          {tAuth("twoFactorBackupHint")}
        </p>
      </div>

      <div className="flex flex-col gap-2 pt-2">
        <Button type="submit" className="w-full" isLoading={isLoading}>
          {tAuth("verifyCodeButton")}
        </Button>
        <Button
          type="button"
          variant="outline"
          className="w-full"
          onClick={onBack}
        >
          {tCommon("back")}
        </Button>
      </div>
    </form>
  );
}

export function SsoDiscoveryForm({
  domain,
  onDomainChange,
  isLoading,
  onSubmit,
  onBack,
}: {
  domain: string;
  onDomainChange: (value: string) => void;
  isLoading: boolean;
  onSubmit: Submit;
  onBack: () => void;
}) {
  const tAuth = useTranslations("auth");
  const tCommon = useTranslations("common");
  return (
    <form className="mt-6 space-y-4" onSubmit={onSubmit}>
      <div>
        <label
          htmlFor="ssoDomain"
          className="block text-sm font-medium text-foreground"
        >
          {tAuth("ssoDomainLabel")}{" "}
          <span className="text-xs text-muted-foreground">
            {tCommon("required")}
          </span>
        </label>
        <div className="mt-1">
          <Input
            id="ssoDomain"
            name="ssoDomain"
            type="text"
            required
            autoFocus
            value={domain}
            onChange={(e) => onDomainChange(e.target.value)}
            placeholder={tAuth("ssoDomainPlaceholder")}
          />
        </div>
      </div>

      <div className="flex flex-col gap-2 pt-2">
        <Button type="submit" className="w-full" isLoading={isLoading}>
          {tAuth("ssoContinueButton")}
        </Button>
        <Button
          type="button"
          variant="outline"
          className="w-full"
          onClick={onBack}
        >
          {tCommon("back")}
        </Button>
      </div>
    </form>
  );
}

export function PasswordForm({
  locale,
  email,
  onEmailChange,
  password,
  onPasswordChange,
  isLoading,
  onSubmit,
  onUseSso,
}: {
  locale: string;
  email: string;
  onEmailChange: (value: string) => void;
  password: string;
  onPasswordChange: (value: string) => void;
  isLoading: boolean;
  onSubmit: Submit;
  onUseSso: () => void;
}) {
  const tAuth = useTranslations("auth");
  const tCommon = useTranslations("common");
  return (
    <form className="mt-6 space-y-4" onSubmit={onSubmit}>
      <div>
        <label
          htmlFor="email"
          className="block text-sm font-medium text-foreground"
        >
          {tAuth("emailLabel")}{" "}
          <span className="text-xs text-muted-foreground">
            {tCommon("required")}
          </span>
        </label>
        <div className="mt-1">
          <Input
            id="email"
            name="email"
            type="email"
            autoComplete="email"
            required
            value={email}
            onChange={(e) => onEmailChange(e.target.value)}
            placeholder={tAuth("emailPlaceholder")}
          />
        </div>
      </div>

      <div>
        <label
          htmlFor="password"
          className="block text-sm font-medium text-foreground"
        >
          {tAuth("passwordLabel")}{" "}
          <span className="text-xs text-muted-foreground">
            {tCommon("required")}
          </span>
        </label>
        <div className="mt-1">
          <Input
            id="password"
            name="password"
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(e) => onPasswordChange(e.target.value)}
            placeholder={tAuth("passwordPlaceholder")}
          />
        </div>
        <p className="mt-2 text-right text-sm">
          <Link
            href={`/${locale}/forgot-password`}
            className="font-medium text-primary hover:underline"
          >
            {tAuth("forgotPasswordLink")}
          </Link>
        </p>
      </div>

      <div className="pt-2">
        <Button type="submit" className="w-full" isLoading={isLoading}>
          {tAuth("signInButton")}
        </Button>
      </div>

      <div className="relative my-4">
        <div className="absolute inset-0 flex items-center">
          <span className="w-full border-t border-border" />
        </div>
        <div className="relative flex justify-center text-xs uppercase">
          <span className="bg-background px-2 text-muted-foreground">
            {tCommon("or")}
          </span>
        </div>
      </div>

      <Button
        type="button"
        variant="outline"
        className="w-full"
        onClick={onUseSso}
      >
        {tAuth("signInWithSso")}
      </Button>
    </form>
  );
}
