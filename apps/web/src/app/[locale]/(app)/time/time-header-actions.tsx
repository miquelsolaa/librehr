// Navigation buttons shown in the time page header.
import Link from "next/link";
import { useTranslations } from "next-intl";
import { Button } from "@librehr/ui";
import { FileText, CheckCircle2, Tablet, Repeat } from "lucide-react";

export function TimeHeaderActions({ locale }: { locale: string }) {
  const t = useTranslations("timeTracking");
  return (
    <>
      <Button asChild variant="ghost" className="min-h-11 max-w-full gap-2">
        <Link href={`/${locale}/kiosk`} className="gap-2">
          <Tablet aria-hidden="true" className="h-4 w-4" />
          {t("kioskTitle")}
        </Link>
      </Button>

      <Button asChild variant="ghost" className="min-h-11 max-w-full gap-2">
        <Link href={`/${locale}/time/shifts`} className="gap-2">
          <Repeat aria-hidden="true" className="h-4 w-4" />
          {t("shiftsNav")}
        </Link>
      </Button>

      <Button asChild variant="ghost" className="min-h-11 max-w-full gap-2">
        <Link href={`/${locale}/time/corrections`} className="gap-2">
          <CheckCircle2 aria-hidden="true" className="h-4 w-4" />
          {t("correctionsTitle")}
        </Link>
      </Button>

      <Button asChild variant="outline" className="min-h-11 max-w-full gap-2">
        <Link href={`/${locale}/time/export`} className="gap-2">
          <FileText aria-hidden="true" className="h-4 w-4" />
          {t("exportTitle")}
        </Link>
      </Button>
    </>
  );
}
