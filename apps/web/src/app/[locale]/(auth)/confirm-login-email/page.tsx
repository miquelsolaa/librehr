"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { Button } from "@librehr/ui";
import { AuthNotice, AuthPanel } from "@/features/auth/auth-panel";
import { getApiClient } from "@/lib/api-client";
import { clearStoredSession } from "@/lib/auth";

function errorKey(error: unknown) {
  const status =
    typeof error === "object" && error !== null && "status" in error
      ? error.status
      : undefined;
  if (status === 400 || status === 404 || status === 422) return "invalidLink";
  if (status === 401 || status === 403) return "confirmationSignIn";
  if (status === 409) return "inUse";
  if (status === 429) return "rateLimited";
  return "genericError";
}

export default function ConfirmLoginEmailPage() {
  const locale = useLocale();
  const t = useTranslations("auth.loginEmailChange");
  const tAuth = useTranslations("auth");
  const common = useTranslations("common");
  const readLink = useRef(false);
  const [token, setToken] = useState<string | null | undefined>();
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<ReturnType<typeof errorKey> | null>(null);

  useEffect(() => {
    if (readLink.current) return;
    readLink.current = true;
    const value = new URLSearchParams(location.hash.slice(1)).get("token");
    if (location.hash)
      history.replaceState(null, "", location.pathname + location.search);
    setToken(value);
  }, []);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!token) return;
    setError(null);
    setBusy(true);
    try {
      await getApiClient().confirmLoginEmailChange({ token });
      clearStoredSession();
      setDone(true);
    } catch (problem) {
      setError(errorKey(problem));
    } finally {
      setBusy(false);
    }
  };

  const linkClass = "text-sm font-medium text-primary underline";
  const signIn = (
    <Link href={`/${locale}/sign-in`} className={linkClass}>
      {tAuth("signInButton")}
    </Link>
  );

  return (
    <AuthPanel
      title={t("confirmTitle")}
      description={token && !done ? t("confirmDescription") : undefined}
    >
      {done ? (
        <div className="space-y-4">
          <AuthNotice tone="success">{t("confirmed")}</AuthNotice>
          {signIn}
        </div>
      ) : token === undefined ? (
        <p className="text-sm text-muted-foreground">{common("loading")}</p>
      ) : !token ||
        error === "invalidLink" ||
        error === "confirmationSignIn" ? (
        <div className="space-y-4">
          <AuthNotice tone="error">{t(error ?? "invalidLink")}</AuthNotice>
          {signIn}
        </div>
      ) : (
        <form onSubmit={submit} className="space-y-4">
          {error && <AuthNotice tone="error">{t(error)}</AuthNotice>}
          <Button type="submit" isLoading={busy} className="w-full">
            {t("confirmTitle")}
          </Button>
        </form>
      )}
    </AuthPanel>
  );
}
