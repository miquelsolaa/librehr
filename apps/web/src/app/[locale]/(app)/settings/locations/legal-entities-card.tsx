"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { Button, Input } from "@librehr/ui";
import type { LegalEntityOption } from "@librehr/contracts";
import { apiClient } from "@/lib/api-client";

/**
 * Creates the organization's first legal entity, shown when there is none
 * to attach a work center to.
 */
export function LegalEntitiesCard({
  onCreated,
}: {
  onCreated: (entity: LegalEntityOption) => void;
}) {
  const t = useTranslations("settings");
  const tCommon = useTranslations("common");
  const [newEntityName, setNewEntityName] = React.useState("");
  const [newEntityTaxId, setNewEntityTaxId] = React.useState("");
  const [creatingEntity, setCreatingEntity] = React.useState(false);
  const [entityCreateError, setEntityCreateError] = React.useState(false);

  const handleCreateEntity = async (e: React.FormEvent) => {
    e.preventDefault();
    setEntityCreateError(false);
    setCreatingEntity(true);
    try {
      const created = await apiClient.createLegalEntity({
        name: newEntityName.trim(),
        cif: newEntityTaxId.trim(),
        country: "ES",
      });
      onCreated(created);
      setNewEntityName("");
      setNewEntityTaxId("");
    } catch {
      setEntityCreateError(true);
    } finally {
      setCreatingEntity(false);
    }
  };

  return (
    <form
      onSubmit={handleCreateEntity}
      className="space-y-3 rounded-card border border-border p-4"
    >
      <p className="text-sm">{t("legalEntitiesEmpty")}</p>
      {entityCreateError && (
        <p role="alert" className="text-sm text-danger">
          {t("legalEntityCreateError")}
        </p>
      )}
      <div className="space-y-1">
        <label htmlFor="entity-name" className="text-sm">
          {t("legalEntityName")}
        </label>
        <Input
          id="entity-name"
          required
          value={newEntityName}
          onChange={(e) => setNewEntityName(e.target.value)}
        />
      </div>
      <div className="space-y-1">
        <label htmlFor="entity-tax-id" className="text-sm">
          {t("legalEntityTaxId")}
        </label>
        <Input
          id="entity-tax-id"
          required
          value={newEntityTaxId}
          onChange={(e) => setNewEntityTaxId(e.target.value)}
        />
      </div>
      <Button type="submit" disabled={creatingEntity}>
        {creatingEntity ? tCommon("loading") : t("createLegalEntity")}
      </Button>
    </form>
  );
}
