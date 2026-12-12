// Translated labels for custom field types and visibilities, shared by the
// definitions list and the create dialog.
import { useTranslations } from "next-intl";

export function useCustomFieldLabels() {
  const t = useTranslations("settings");

  const typeLabel = (type: string): string => {
    switch (type) {
      case "text":
        return t("customFieldTypeText");
      case "number":
        return t("customFieldTypeNumber");
      case "date":
        return t("customFieldTypeDate");
      case "select":
        return t("customFieldTypeSelect");
      default:
        return type;
    }
  };

  const visibilityLabel = (value: string): string => {
    switch (value) {
      case "employee":
        return t("customFieldVisibilityEmployee");
      case "manager":
        return t("customFieldVisibilityManager");
      case "hr":
        return t("customFieldVisibilityHr");
      case "admin":
        return t("customFieldVisibilityAdmin");
      case "public":
        return t("customFieldVisibilityPublic");
      default:
        return value;
    }
  };

  return { typeLabel, visibilityLabel };
}
