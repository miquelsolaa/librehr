// The custom field definitions list (loading, error, empty and rows).
import { useTranslations } from "next-intl";
import { Sliders, Trash2, Tag, Eye } from "lucide-react";
import { Badge, Button } from "@librehr/ui";
import type { CustomFieldDefinition } from "@librehr/contracts";
import { useCustomFieldLabels } from "./custom-field-labels";

export function CustomFieldList({
  definitions,
  loading,
  loadError,
  onRetry,
  onDelete,
}: {
  definitions: CustomFieldDefinition[];
  loading: boolean;
  loadError: boolean;
  onRetry: () => void;
  onDelete: (id: string) => void;
}) {
  const t = useTranslations("settings");
  const tCommon = useTranslations("common");
  const { typeLabel, visibilityLabel } = useCustomFieldLabels();

  return (
    <div className="rounded-card border border-border bg-surface divide-y divide-border">
      {loading ? (
        <div className="p-8 text-center text-sm text-muted-foreground">
          {tCommon("loading")}
        </div>
      ) : loadError ? (
        <div role="alert" className="space-y-3 p-8 text-center text-sm">
          <p>{t("loadError")}</p>
          <Button variant="outline" onClick={onRetry}>
            {t("retry")}
          </Button>
        </div>
      ) : definitions.length === 0 ? (
        <div className="p-8 text-center text-sm text-muted-foreground">
          {t("customFieldsEmpty")}
        </div>
      ) : (
        definitions.map((def) => (
          <div key={def.id} className="flex items-center justify-between p-4">
            <div className="flex items-center gap-3">
              <div className="flex h-9 w-9 items-center justify-center rounded-input bg-primary/10 text-primary">
                <Sliders className="h-4 w-4" />
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="text-sm font-semibold text-foreground">
                    {def.name}
                  </h3>
                  <code className="text-xs bg-surface-raised px-1.5 py-0.5 rounded-sm text-muted-foreground font-mono">
                    {def.code}
                  </code>
                  {def.required && (
                    <Badge
                      variant="outline"
                      className="text-xs text-warning border-warning/30"
                    >
                      {t("customFieldRequiredBadge")}
                    </Badge>
                  )}
                </div>
                <div className="flex items-center gap-2 pt-1 text-xs text-muted-foreground">
                  <span className="flex items-center gap-1">
                    <Tag className="h-3 w-3" aria-hidden="true" />
                    {t("customFieldTypeValue", {
                      type: typeLabel(def.fieldType),
                    })}
                  </span>
                  <span>&middot;</span>
                  <span className="flex items-center gap-1">
                    <Eye className="h-3 w-3" aria-hidden="true" />
                    {t("customFieldVisibilityValue", {
                      visibility: visibilityLabel(def.visibility),
                    })}
                  </span>
                  {def.options && def.options.length > 0 && (
                    <>
                      <span>&middot;</span>
                      <span>
                        {t("customFieldOptionsValue", {
                          options: def.options.join(", "),
                        })}
                      </span>
                    </>
                  )}
                </div>
              </div>
            </div>

            <Button
              size="sm"
              variant="outline"
              className="text-danger hover:bg-danger/10 hover:text-danger gap-1.5"
              onClick={() => onDelete(def.id)}
              aria-label={t("customFieldDelete", { name: def.name })}
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{tCommon("delete")}</span>
            </Button>
          </div>
        ))
      )}
    </div>
  );
}
