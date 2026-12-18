"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useTranslations } from "next-intl";
import {
  Building2,
  MapPin,
  KeyRound,
  Sliders,
  ShieldCheck,
  Globe,
  Webhook,
  ChevronRight,
  Clock,
  ClipboardCheck,
  CalendarClock,
  FolderKanban,
  Archive,
  ScrollText,
  Timer,
} from "lucide-react";
import { Badge } from "@librehr/ui";

import { PageHeader } from "@librehr/ui";
import { OrganizationSettingsForm } from "./organization-settings-form";
import { OrganizationWorkingWeekForm } from "./organization-working-week-form";
export default function SettingsPage() {
  const params = useParams();
  const locale = (params?.["locale"] as string) ?? "es";
  const tNav = useTranslations("nav");
  const t = useTranslations("settings");
  const tSchedule = useTranslations("scheduleSettings");
  const tAuditors = useTranslations("auditorAccess");
  const tKiosks = useTranslations("kioskAccess");
  const tPolicies = useTranslations("leavePolicies");
  const tGroups = useTranslations("orgGroups");
  const tAuditExport = useTranslations("auditExport");

  const tRetention = useTranslations("retention");
  const tWorkingTime = useTranslations("workingTimePolicy");

  const settingsCards = [
    {
      title: tSchedule("title"),
      description: tSchedule("linkDescription"),
      href: `/${locale}/settings/time`,
      icon: <Clock className="h-5 w-5 text-primary" />,
    },
    {
      title: tWorkingTime("title"),
      description: tWorkingTime("linkDescription"),
      href: `/${locale}/settings/working-time`,
      icon: <Timer className="h-5 w-5 text-primary" />,
    },
    {
      title: tPolicies("title"),
      description: tPolicies("linkDescription"),
      href: `/${locale}/settings/leave-policies`,
      icon: <CalendarClock className="h-5 w-5 text-primary" />,
    },
    {
      title: t("departmentsTitle"),
      description: t("departmentsDescription"),
      href: `/${locale}/settings/departments`,
      icon: <Building2 className="h-5 w-5 text-primary" />,
    },
    {
      title: tGroups("title"),
      description: tGroups("linkDescription"),
      href: `/${locale}/settings/groups`,
      icon: <FolderKanban className="h-5 w-5 text-primary" />,
    },
    {
      title: t("locationsTitle"),
      description: t("locationsDescription"),
      href: `/${locale}/settings/locations`,
      icon: <MapPin className="h-5 w-5 text-primary" />,
    },
    {
      title: t("tokensTitle"),
      description: t("tokensDescription"),
      href: `/${locale}/settings/tokens`,
      icon: <KeyRound className="h-5 w-5 text-primary" />,
    },
    {
      title: t("customFieldsTitle"),
      description: t("customFieldsCardDescription"),
      href: `/${locale}/settings/custom-fields`,
      icon: <Sliders className="h-5 w-5 text-primary" />,
    },
    {
      title: tRetention("title"),
      description: tRetention("description"),
      href: `/${locale}/settings/retention`,
      icon: <Archive className="h-5 w-5 text-primary" />,
    },
    {
      title: t("securityCardTitle"),
      description: t("securityCardDescription"),
      href: `/${locale}/settings/security`,
      icon: <ShieldCheck className="h-5 w-5 text-primary" />,
    },
    {
      title: tAuditors("title"),
      description: tAuditors("linkDescription"),
      href: `/${locale}/settings/auditors`,
      icon: <ClipboardCheck className="h-5 w-5 text-primary" />,
    },
    {
      title: tKiosks("title"),
      description: tKiosks("linkDescription"),
      href: `/${locale}/settings/kiosks`,
      icon: <Clock className="h-5 w-5 text-primary" />,
    },
    {
      title: tAuditExport("linkTitle"),
      description: tAuditExport("linkDescription"),
      href: `/${locale}/settings/audit`,
      icon: <ScrollText className="h-5 w-5 text-primary" />,
    },
    {
      title: t("ssoCardTitle"),
      description: t("ssoCardDescription"),
      href: `/${locale}/settings/sso`,
      icon: <Globe className="h-5 w-5 text-primary" />,
      // LIC-003: Business edition feature (docs/editions.md).
      badge: t("businessBadge"),
    },
    {
      title: t("webhooksCardTitle"),
      description: t("webhooksCardDescription"),
      href: `/${locale}/settings/webhooks`,
      icon: <Webhook className="h-5 w-5 text-primary" />,
    },
  ];

  return (
    <div className="space-y-6">
      <PageHeader
        title={tNav("settings")}
        description={t("settingsDescription")}
      />

      <OrganizationSettingsForm />
      <OrganizationWorkingWeekForm />

      <div className="grid gap-4 sm:grid-cols-2">
        {settingsCards.map((card) => (
          <Link
            key={card.href}
            href={card.href}
            className="group flex items-center justify-between rounded-card border border-border bg-surface p-5 hover:border-primary/50 hover:bg-surface-raised transition-all"
          >
            <div className="flex items-center gap-4">
              <div className="flex h-11 w-11 items-center justify-center rounded-input bg-primary/10">
                {card.icon}
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <h2 className="text-base font-semibold text-foreground group-hover:text-primary transition-colors">
                    {card.title}
                  </h2>
                  {"badge" in card && card.badge ? (
                    <Badge variant="outline">{card.badge}</Badge>
                  ) : null}
                </div>
                <p className="text-xs text-muted-foreground line-clamp-2">
                  {card.description}
                </p>
              </div>
            </div>
            <ChevronRight className="h-5 w-5 text-muted-foreground group-hover:text-primary transition-colors" />
          </Link>
        ))}
      </div>
    </div>
  );
}
