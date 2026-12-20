"use client";

import * as React from "react";
import { usePathname, useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { LogOut, Tablet } from "lucide-react";
import { Button } from "@librehr/ui";
import { getApiClient } from "@/lib/api-client";
import { signOut } from "@/lib/auth";

/**
 * TIM-010 (ADR 0005): the whole application shell of a kiosk device account.
 * It shows the kiosk screen and a way to sign out, and nothing that leads
 * anywhere else. The API refuses every other route for the role; this shell
 * only follows, so the device never shows screens that would fail.
 */
export function KioskShell({
  locale,
  children,
}: {
  locale: string;
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const t = useTranslations("timeTracking");
  const tAuth = useTranslations("auth");
  const [orgName, setOrgName] = React.useState("");
  const [signingOut, setSigningOut] = React.useState(false);

  const kioskPath = `/${locale}/kiosk`;
  const onKiosk = pathname === kioskPath;

  // Any other address (a bookmark, the post-sign-in landing page) leads back
  // to the kiosk screen.
  React.useEffect(() => {
    if (!onKiosk) router.replace(kioskPath);
  }, [onKiosk, kioskPath, router]);

  React.useEffect(() => {
    let active = true;
    void getApiClient()
      .getMe()
      .then(({ organization }) => {
        if (active) setOrgName(organization.name);
      })
      .catch(() => {
        // The notice falls back to the product name.
      });
    return () => {
      active = false;
    };
  }, []);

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
        <div className="flex min-w-0 items-center gap-2 text-sm text-muted-foreground">
          <Tablet className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span className="font-medium text-foreground">
            {t("kioskDeviceLabel")}
          </span>
          <span className="hidden min-w-0 truncate sm:inline">
            {t("kioskDeviceNotice", { orgName: orgName || "LibreHR" })}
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
      <main id="main-content" tabIndex={-1} className="flex-1 p-4 md:p-8">
        {onKiosk ? children : null}
      </main>
    </div>
  );
}
