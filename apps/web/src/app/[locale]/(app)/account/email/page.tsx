"use client";

import { useState, type FormEvent } from "react";
import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { Button, Input, PageHeader } from "@librehr/ui";
import { locales, defaultLocale } from "@librehr/i18n";
import { AuthNotice } from "@/features/auth/auth-panel";
import { getApiClient } from "@/lib/api-client";

function errorKey(error: unknown) {
  if (typeof error !== "object" || error === null) return "genericError";
  const code = "code" in error ? error.code : undefined;
  const status = "status" in error ? error.status : undefined;
  if (code === "INVALID_CREDENTIALS") return "wrongPassword";
  if (code === "LOGIN_EMAIL_PASSWORD_REQUIRED") return "passwordRequired";
  if (code === "LOGIN_EMAIL_UNCHANGED") return "unchanged";
  if (code === "EMAIL_UNAVAILABLE") return "unavailable";
  if (status === 401) return "signInRequired";
  if (status === 422) return "invalidEmail";
  if (status === 429) return "rateLimited";
  return "genericError";
}

export default function ChangeLoginEmailPage() {
  const preferredLocale = useLocale();
  const locale =
    locales.find((value) => value === preferredLocale) ?? defaultLocale;
  const t = useTranslations("auth.loginEmailChange");
  const tAuth = useTranslations("auth");
  const [newEmail, setNewEmail] = useState("");
  const [currentPassword, setCurrentPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<ReturnType<typeof errorKey> | null>(null);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await getApiClient().requestLoginEmailChange({
        locale,
        newEmail,
        currentPassword,
      });
      setCurrentPassword("");
      setSent(true);
    } catch (problem) {
      setError(errorKey(problem));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader title={t("title")} description={t("description")} />
      <div className="max-w-md">
        {sent ? (
          <AuthNotice tone="success">{t("submitted")}</AuthNotice>
        ) : (
          <form onSubmit={submit} className="space-y-5">
            <div className="space-y-2">
              <label
                htmlFor="login-new-email"
                className="block text-sm font-medium"
              >
                {t("newEmail")}
              </label>
              <Input
                id="login-new-email"
                type="email"
                autoComplete="email"
                maxLength={254}
                required
                value={newEmail}
                onChange={(event) => setNewEmail(event.target.value)}
              />
            </div>
            <div className="space-y-2">
              <label
                htmlFor="login-current-password"
                className="block text-sm font-medium"
              >
                {t("currentPassword")}
              </label>
              <Input
                id="login-current-password"
                type="password"
                autoComplete="current-password"
                maxLength={1024}
                required
                value={currentPassword}
                onChange={(event) => setCurrentPassword(event.target.value)}
              />
            </div>
            {error && (
              <AuthNotice tone="error">
                {t(error)}
                {error === "signInRequired" && (
                  <Link
                    href={`/${locale}/sign-in`}
                    className="ms-2 font-medium underline"
                  >
                    {tAuth("signInButton")}
                  </Link>
                )}
              </AuthNotice>
            )}
            <Button type="submit" isLoading={busy}>
              {t("sendLink")}
            </Button>
          </form>
        )}
      </div>
    </div>
  );
}
