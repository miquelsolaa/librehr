"use client";

import * as React from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Building2 } from "lucide-react";
import { Button } from "@librehr/ui";
import { apiClient } from "../../../../lib/api-client.js";
import { SetupAccountStep } from "./setup-account-step";
import { SetupOrganizationStep } from "./setup-organization-step";
import { SetupReviewStep } from "./setup-review-step";
import type { SetupFormData } from "./setup-types";

export default function SetupWizardPage() {
  const params = useParams();
  const router = useRouter();
  const locale = (params?.["locale"] as string) ?? "es";
  const t = useTranslations("setup");

  const [step, setStep] = React.useState<1 | 2 | 3>(1);
  const [submitting, setSubmitting] = React.useState(false);
  const [error, setError] = React.useState("");
  const [alreadyCompleted, setAlreadyCompleted] = React.useState(false);
  // ORG-001: sent as a header, never part of the form data.
  const [setupToken, setSetupToken] = React.useState("");
  const [tokenRejected, setTokenRejected] = React.useState(false);
  const completedHeading = React.useRef<HTMLHeadingElement>(null);

  // The submit button disappears with the form; keep keyboard and screen
  // reader users on the message that replaced it.
  React.useEffect(() => {
    if (alreadyCompleted) completedHeading.current?.focus();
  }, [alreadyCompleted]);

  // Form State
  const [formData, setFormData] = React.useState<SetupFormData>({
    // Nothing is pre-filled: sample values would be submitted unnoticed, and
    // the password must be typed by the administrator.
    orgName: "",
    orgSlug: "",
    adminName: "",
    adminEmail: "",
    adminPassword: "",
    defaultLocale: (locale as "ca" | "es" | "en") || "ca",
    timezone: "Europe/Madrid",
    legalEntityName: "",
    legalEntityCif: "",
    locationName: "",
    locationCity: "",
    locationRegion: "CT",
  });

  const updateField = (field: keyof SetupFormData, value: string) => {
    setFormData((prev) => {
      const next = { ...prev, [field]: value };
      // Auto-generate slug from name if modifying orgName and slug wasn't manually edited
      if (
        field === "orgName" &&
        (!prev.orgSlug ||
          prev.orgSlug ===
            prev.orgName.toLowerCase().replace(/[^a-z0-9]/g, "-"))
      ) {
        next.orgSlug = value
          .toLowerCase()
          .replace(/[^a-z0-9]/g, "-")
          .replace(/-+/g, "-")
          .replace(/^-|-$/g, "");
      }
      return next;
    });
  };

  const handleNextStep1 = (e: React.FormEvent) => {
    e.preventDefault();
    if (!setupToken) {
      setError(t("setupTokenRequired"));
      return;
    }
    if (
      !formData.orgName ||
      !formData.orgSlug ||
      !formData.adminEmail ||
      !formData.adminPassword
    ) {
      setError(t("requiredStep1"));
      return;
    }
    setError("");
    setStep(2);
  };

  const handleNextStep2 = (e: React.FormEvent) => {
    e.preventDefault();
    if (
      !formData.legalEntityName ||
      !formData.legalEntityCif ||
      !formData.locationName ||
      !formData.locationCity
    ) {
      setError(t("requiredStep2"));
      return;
    }
    setError("");
    setStep(3);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError("");
    try {
      await apiClient.runSetupWizard(
        {
          orgName: formData.orgName,
          orgSlug: formData.orgSlug,
          adminName: formData.adminName,
          adminEmail: formData.adminEmail,
          adminPassword: formData.adminPassword,
          defaultLocale: formData.defaultLocale,
          timezone: formData.timezone,
          legalEntityName: formData.legalEntityName,
          legalEntityCif: formData.legalEntityCif,
          locationName: formData.locationName,
          locationCity: formData.locationCity,
          locationRegion: formData.locationRegion,
        },
        setupToken,
      );

      router.push(`/${locale}/sign-in`);
    } catch (err) {
      const code =
        typeof err === "object" && err !== null && "code" in err
          ? err.code
          : undefined;
      // A wrong token: back to the step that holds the field.
      if (code === "SETUP_TOKEN_INVALID") {
        setTokenRejected(true);
        setStep(1);
        setError(t("setupTokenInvalid"));
        return;
      }
      // The API refuses setup once an organization exists (409).
      if (code === "SETUP_ALREADY_COMPLETED") {
        setAlreadyCompleted(true);
        setFormData((prev) => ({ ...prev, adminPassword: "" }));
        return;
      }
      setError(t("setupFailed"));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="mx-auto max-w-xl space-y-8 py-8">
      {/* Header */}
      <div className="text-center space-y-2">
        <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-input bg-primary/10 text-primary">
          <Building2 className="h-6 w-6" />
        </div>
        <h1 className="text-2xl font-semibold tracking-tight text-foreground">
          {t("title")}
        </h1>
        {!alreadyCompleted && (
          <p className="text-sm text-muted-foreground">{t("subtitle")}</p>
        )}
      </div>

      {alreadyCompleted && (
        <section
          aria-labelledby="setup-completed-title"
          className="space-y-4 rounded-card border border-border bg-surface p-6 text-center"
        >
          <h2
            ref={completedHeading}
            tabIndex={-1}
            id="setup-completed-title"
            className="text-base font-semibold text-foreground"
          >
            {t("alreadyCompletedTitle")}
          </h2>
          <p className="text-sm text-muted-foreground">
            {t("alreadyCompletedDescription")}
          </p>
          <Button asChild>
            <Link href={`/${locale}/sign-in`}>{t("goToSignIn")}</Link>
          </Button>
        </section>
      )}

      {/* Steps Indicator */}
      {!alreadyCompleted && (
        <div className="flex items-center justify-between border-b border-border pb-4 text-xs font-medium">
          <span
            className={
              step >= 1 ? "text-primary font-semibold" : "text-muted-foreground"
            }
          >
            {t("step1")}
          </span>
          <span
            className={
              step >= 2 ? "text-primary font-semibold" : "text-muted-foreground"
            }
          >
            {t("step2")}
          </span>
          <span
            className={
              step === 3
                ? "text-primary font-semibold"
                : "text-muted-foreground"
            }
          >
            {t("step3")}
          </span>
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="rounded-card bg-danger/10 p-3 text-sm text-danger"
        >
          {error}
        </div>
      )}

      {!alreadyCompleted && step === 1 && (
        <SetupAccountStep
          formData={formData}
          updateField={updateField}
          setupToken={setupToken}
          tokenRejected={tokenRejected}
          onTokenChange={(value) => {
            setSetupToken(value);
            setTokenRejected(false);
          }}
          onSubmit={handleNextStep1}
        />
      )}

      {!alreadyCompleted && step === 2 && (
        <SetupOrganizationStep
          formData={formData}
          updateField={updateField}
          onBack={() => setStep(1)}
          onSubmit={handleNextStep2}
        />
      )}

      {!alreadyCompleted && step === 3 && (
        <SetupReviewStep
          formData={formData}
          submitting={submitting}
          onBack={() => setStep(2)}
          onSubmit={handleSubmit}
        />
      )}
    </div>
  );
}
