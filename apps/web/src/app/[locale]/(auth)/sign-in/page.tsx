"use client";

import * as React from "react";
import { useRouter, useParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { LibreHRMark } from "@librehr/ui";
import {
  SSO_REQUIRED_CODE,
  SsoErrorCodeSchema,
  type SsoErrorCode,
} from "@librehr/contracts";
import { getApiClient } from "@/lib/api-client";
import { setStoredSession } from "@/lib/auth";
import { RETURN_TO_PARAM, safeReturnPath } from "@/lib/return-path";
import { DayRingPanel } from "./day-ring-panel";
import { PasswordForm, SsoDiscoveryForm, TwoFactorForm } from "./sign-in-forms";

// AUTH-004: causes named only once the identity provider has authenticated
// the person; state, token and provider failures share a generic message.
const SSO_ERROR_MESSAGES: Partial<Record<SsoErrorCode, string>> = {
  SSO_NO_ACCOUNT: "ssoErrorNoAccount",
  SSO_DOMAIN_NOT_ALLOWED: "ssoErrorDomainNotAllowed",
  SSO_IDENTITY_CONFLICT: "ssoErrorIdentityConflict",
  SSO_EMAIL_NOT_VERIFIED: "ssoErrorEmailNotVerified",
  SSO_MULTI_ORG_ACCOUNT: "ssoErrorMultiOrgAccount",
};

/** Whether an API error is the AUTH-004 "organization requires SSO" 403. */
function isSsoRequired(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    err.code === SSO_REQUIRED_CODE
  );
}

export default function SignInPage() {
  const router = useRouter();
  const params = useParams();
  const locale = (params?.["locale"] as string | undefined) ?? "ca";

  const tAuth = useTranslations("auth");

  // Where to go once signed in: the page an expired session left, when the
  // address bar names a safe same-origin path, else home.
  const continueAfterSignIn = React.useCallback(() => {
    const returnTo = safeReturnPath(
      new URLSearchParams(window.location.search).get(RETURN_TO_PARAM),
      window.location.origin,
    );
    router.push(returnTo ?? `/${locale}/home`);
  }, [router, locale]);

  const [email, setEmail] = React.useState("");
  const [password, setPassword] = React.useState("");
  const [isLoading, setIsLoading] = React.useState(false);
  const [errorMessage, setErrorMessage] = React.useState<string | null>(null);

  // 2FA Challenge State
  const [challengeToken, setChallengeToken] = React.useState<string | null>(
    null,
  );
  const [twoFactorCode, setTwoFactorCode] = React.useState("");

  // Coming back from GET /v1/sso/callback: an error code in the query, or a
  // 2FA challenge in the fragment (never sent to a server). Both are read
  // once and removed from the address bar.
  React.useEffect(() => {
    const url = new URL(window.location.href);
    const ssoError = url.searchParams.get("sso_error");
    const challenge = new URLSearchParams(url.hash.slice(1)).get(
      "sso_challenge",
    );
    if (ssoError === null && !url.hash) return;
    url.searchParams.delete("sso_error");
    window.history.replaceState(null, "", url.pathname + url.search);
    if (challenge) {
      setChallengeToken(challenge);
    } else if (ssoError !== null) {
      const code = SsoErrorCodeSchema.safeParse(ssoError);
      const key = code.success ? SSO_ERROR_MESSAGES[code.data] : undefined;
      setErrorMessage(tAuth(key ?? "ssoErrorGeneric"));
    }
  }, [tAuth]);

  // SSO Flow State
  const [showSsoPrompt, setShowSsoPrompt] = React.useState(false);
  const [ssoDomain, setSsoDomain] = React.useState("");

  // AUTH-004: the password was right, but the organization signs in with
  // SSO. Opens the SSO prompt, prefilled with the email's domain.
  const showSsoRequired = React.useCallback(
    (fromEmail: string) => {
      setErrorMessage(tAuth("ssoRequired"));
      setSsoDomain(fromEmail.split("@")[1]?.trim() ?? "");
      setShowSsoPrompt(true);
    },
    [tAuth],
  );

  // The invitation page sends here with ?sso=required&domain=<domain> after
  // accepting into an organization that requires SSO (the domain only, never
  // the full email address).
  React.useEffect(() => {
    const query = new URLSearchParams(window.location.search);
    if (query.get("sso") !== "required") return;
    const domain = query.get("domain")?.trim() ?? "";
    showSsoRequired(domain ? `@${domain}` : "");
  }, [showSsoRequired]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsLoading(true);
    setErrorMessage(null);

    try {
      const client = getApiClient();
      const res = await client.signIn({ email, password });

      if ("requiresTwoFactor" in res && res.requiresTwoFactor) {
        setChallengeToken(res.challengeToken);
        setIsLoading(false);
        return;
      }

      if ("user" in res) {
        setStoredSession({
          userId: res.user.id,
          email: res.user.email,
          name: res.user.name,
          organizationId: res.user.organizationId,
          role: res.user.role,
        });

        continueAfterSignIn();
      }
    } catch (err) {
      if (isSsoRequired(err)) showSsoRequired(email);
      else setErrorMessage(tAuth("invalidCredentials"));
    } finally {
      setIsLoading(false);
    }
  };

  const handleVerify2Fa = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!challengeToken) return;

    setIsLoading(true);
    setErrorMessage(null);

    try {
      const client = getApiClient();
      const res = await client.verifyTwoFactor({
        challengeToken,
        code: twoFactorCode,
      });

      setStoredSession({
        userId: res.user.id,
        email: res.user.email,
        name: res.user.name,
        organizationId: res.user.organizationId,
        role: res.user.role,
      });

      continueAfterSignIn();
    } catch (err) {
      if (isSsoRequired(err)) {
        setChallengeToken(null);
        setTwoFactorCode("");
        showSsoRequired(email);
      } else {
        setErrorMessage(tAuth("invalid2FaCode"));
      }
    } finally {
      setIsLoading(false);
    }
  };

  const handleSsoAuthorize = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsLoading(true);
    setErrorMessage(null);

    try {
      const client = getApiClient();
      const res = await client.authorizeSso({
        domain: ssoDomain.trim() || undefined,
        email: email.trim() || undefined,
        locale: locale === "es" || locale === "en" ? locale : "ca",
      });

      window.location.href = res.authorizationUrl;
    } catch {
      setErrorMessage(tAuth("ssoNotFound"));
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="grid min-h-screen bg-background lg:grid-cols-[5fr_6fr]">
      <DayRingPanel locale={locale} />
      <main className="flex items-center px-4 py-12 sm:px-10 lg:px-16 xl:px-24">
        <div className="mx-auto w-full max-w-sm space-y-8 lg:mx-0">
          <div>
            <LibreHRMark
              size={40}
              aria-hidden="true"
              className="text-primary"
            />
            <h1 className="mt-6 font-display text-3xl font-semibold tracking-tight text-foreground">
              {challengeToken ? tAuth("twoFactorTitle") : tAuth("signInTitle")}
            </h1>
            <p className="mt-2 text-sm text-muted-foreground">
              {challengeToken
                ? tAuth("twoFactorDescription")
                : tAuth("signInDescription")}
            </p>
          </div>

          {errorMessage && (
            <div
              role="alert"
              className="rounded-input border border-danger/30 bg-danger/10 p-3 text-sm text-danger"
            >
              {errorMessage}
            </div>
          )}

          {challengeToken ? (
            <TwoFactorForm
              code={twoFactorCode}
              onCodeChange={setTwoFactorCode}
              isLoading={isLoading}
              onSubmit={handleVerify2Fa}
              onBack={() => {
                setChallengeToken(null);
                setTwoFactorCode("");
              }}
            />
          ) : showSsoPrompt ? (
            <SsoDiscoveryForm
              domain={ssoDomain}
              onDomainChange={setSsoDomain}
              isLoading={isLoading}
              onSubmit={handleSsoAuthorize}
              onBack={() => setShowSsoPrompt(false)}
            />
          ) : (
            <PasswordForm
              locale={locale}
              email={email}
              onEmailChange={setEmail}
              password={password}
              onPasswordChange={setPassword}
              isLoading={isLoading}
              onSubmit={handleSubmit}
              onUseSso={() => setShowSsoPrompt(true)}
            />
          )}
        </div>
      </main>
    </div>
  );
}
