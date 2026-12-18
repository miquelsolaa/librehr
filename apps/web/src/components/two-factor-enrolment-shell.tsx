"use client";

import * as React from "react";
import { usePathname, useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { LogOut, ShieldAlert } from "lucide-react";
import { Button } from "@librehr/ui";
import { signOut } from "@/lib/auth";

/**
 * AUTH-003: the whole application shell while the organization requires 2FA
 * and the account has not enrolled. It shows the security settings page,
 * where 2FA is set up, with a notice saying why, and a way to sign out;
 * nothing that leads anywhere else. The API refuses every other route with
 * TWO_FACTOR_ENROLMENT_REQUIRED; this shell only follows, so the person never
 * lands on screens that would fail.
 */
export function TwoFactorEnrolmentShell({
  locale,
  orgName,
  children,
}: {
  locale: string;
  orgName: string;
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const t = useTranslations("settings");
  const tAuth = useTranslations("auth");
  const [signingOut, setSigningOut] = React.useState(false);

  const enrolPath = `/${locale}/settings/security`;
  const onEnrolPage = pathname === enrolPath;

  // Any other address (a bookmark, the post-sign-in landing page, a screen
  // that was open when the setting changed) leads to enrolment.
  React.useEffect(() => {
    if (!onEnrolPage) router.replace(enrolPath);
  }, [onEnrolPage, enrolPath, router]);

  const handleSignOut = async () => {
    setSigningOut(true);
    try {
      await signOut();
    } catch {
      // The local profile is cleared regardless; the cookie expires anyway.
    } finally {
      router.push(`/${locale}/sign-in`);
    }
  };

  return (
    <div className="flex min-h-screen flex-col bg-background">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3">
        <div className="flex min-w-0 items-center gap-2 text-sm">
          <ShieldAlert
            className="h-4 w-4 shrink-0 text-muted-foreground"
            aria-hidden="true"
          />
          <span className="font-medium text-foreground">
            {t("twoFactorEnrolmentRequiredLabel")}
          </span>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="gap-2"
          disabled={signingOut}
          onClick={() => void handleSignOut()}
        >
          <LogOut className="h-4 w-4" aria-hidden="true" />
          <span>{tAuth("signOut")}</span>
        </Button>
      </header>
      <main
        id="main-content"
        tabIndex={-1}
        className="mx-auto w-full max-w-[1280px] flex-1 space-y-6 p-4 md:p-8"
      >
        <section
          data-two-factor-enrolment="required"
          aria-labelledby="two-factor-enrolment-title"
          className="rounded-lg border border-warning/30 bg-warning/10 p-4 text-sm text-foreground"
        >
          <h2 id="two-factor-enrolment-title" className="font-semibold">
            {t("twoFactorEnrolmentRequiredTitle")}
          </h2>
          <p className="mt-1">
            {t("twoFactorEnrolmentRequiredText", {
              orgName: orgName || "LibreHR",
            })}
          </p>
        </section>
        {onEnrolPage ? children : null}
      </main>
    </div>
  );
}
