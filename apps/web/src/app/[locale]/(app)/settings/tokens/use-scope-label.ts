// Translated label for a personal access token scope, shared by the create
// dialog and the token list.
import { useTranslations } from "next-intl";

export function useScopeLabel() {
  const t = useTranslations("tokens");
  return (scope: string): string => {
    switch (scope) {
      case "read":
        return t("scopeRead");
      case "write":
        return t("scopeWrite");
      case "admin":
        return t("scopeAdmin");
      default:
        return scope;
    }
  };
}
