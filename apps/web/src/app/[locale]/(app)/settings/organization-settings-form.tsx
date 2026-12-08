"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { Input } from "@librehr/ui";
import { apiUrl, getApiClient } from "@/lib/api-client";
import { getStoredSession } from "@/lib/auth";

type SaveStatus = "idle" | "saving" | "saved" | "error";

/**
 * ADM-003: the organization display name, editable by administrators. The API
 * is the gate (org.write, no personal access tokens); this form is shown only
 * to admins so others never see an edit they cannot make.
 */
export function OrganizationSettingsForm() {
  const t = useTranslations("settings");
  const [canEdit, setCanEdit] = React.useState(false);
  const [name, setName] = React.useState("");
  const [status, setStatus] = React.useState<SaveStatus>("idle");

  React.useEffect(() => {
    if (getStoredSession()?.role !== "admin") return;
    setCanEdit(true);
    getApiClient()
      .getOrganization()
      .then((org) => setName(org.name))
      .catch(() => setStatus("error"));
  }, []);

  if (!canEdit) return null;

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setStatus("saving");
    try {
      const res = await fetch(apiUrl("/v1/org"), {
        method: "PATCH",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
      });
      if (!res.ok) throw new Error(String(res.status));
      setStatus("saved");
    } catch {
      setStatus("error");
    }
  }

  return (
    <section
      aria-labelledby="org-settings-title"
      className="rounded-card border border-border bg-surface p-5 space-y-3"
    >
      <h2 id="org-settings-title" className="text-base font-semibold">
        {t("orgTitle")}
      </h2>
      <form onSubmit={save} className="flex flex-wrap items-end gap-3">
        <div className="space-y-1.5">
          <label htmlFor="org-name" className="text-xs font-medium">
            {t("orgNameLabel")}
          </label>
          <Input
            id="org-name"
            required
            minLength={2}
            maxLength={120}
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              setStatus("idle");
            }}
          />
        </div>
        <button
          type="submit"
          disabled={status === "saving"}
          className="min-h-11 rounded-input bg-primary px-4 text-sm text-primary-foreground"
        >
          {t("orgNameSave")}
        </button>
      </form>
      {status === "saved" && (
        <p role="status" className="text-sm">
          {t("orgNameSaved")}
        </p>
      )}
      {status === "error" && (
        <p role="alert" className="text-sm text-destructive">
          {t("orgNameError")}
        </p>
      )}
    </section>
  );
}
