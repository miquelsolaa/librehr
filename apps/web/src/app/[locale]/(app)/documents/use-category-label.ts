import { useTranslations } from "next-intl";

/** Translated label of a stored document category. */
export function useCategoryLabel(): (value: string) => string {
  const t = useTranslations("documents");
  return (value) => {
    switch (value) {
      case "contracts":
        return t("categoryContracts");
      case "payslips":
        return t("categoryPayslips");
      case "certificates":
        return t("categoryCertificates");
      case "company_policies":
        return t("categoryPolicies");
      case "other":
        return t("categoryOther");
      default:
        return value;
    }
  };
}
