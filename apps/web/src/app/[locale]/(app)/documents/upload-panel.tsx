"use client";

import { useTranslations } from "next-intl";
import { Button } from "@librehr/ui";
import {
  DOCUMENT_UPLOAD_ACCEPT,
  type DocumentCategory,
} from "@librehr/contracts";
import type { DocumentUploadState } from "./use-document-upload";

/** Form of the "upload" tab: one document for a person or the company. */
export function UploadPanel({ upload }: { upload: DocumentUploadState }) {
  const t = useTranslations("documents");
  const {
    title,
    setTitle,
    category,
    setCategory,
    audienceType,
    setAudienceType,
    uploadFile,
    setUploadFile,
    uploading,
    handleFileUpload,
  } = upload;

  return (
    <div className="max-w-xl rounded-card border border-border bg-surface p-6">
      <h2 className="mb-4 text-base font-semibold text-foreground">
        {t("uploadTitle")}
      </h2>
      <form onSubmit={handleFileUpload} className="space-y-4">
        <div>
          <label
            htmlFor="doc-upload-title"
            className="block text-sm font-medium text-foreground mb-1"
          >
            {t("documentTitle")}
          </label>
          <input
            id="doc-upload-title"
            type="text"
            required
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder={t("documentTitlePlaceholder")}
            className="w-full h-9 rounded-md border border-border bg-background px-3 text-sm focus:outline-hidden focus:ring-2 focus:ring-primary"
          />
        </div>

        <div>
          <label
            htmlFor="doc-upload-category"
            className="block text-sm font-medium text-foreground mb-1"
          >
            {t("selectCategory")}
          </label>
          <select
            id="doc-upload-category"
            value={category}
            onChange={(e) => setCategory(e.target.value as DocumentCategory)}
            className="w-full h-9 rounded-md border border-border bg-background px-3 text-sm focus:outline-hidden focus:ring-2 focus:ring-primary"
          >
            <option value="contracts">{t("categoryContracts")}</option>
            <option value="payslips">{t("categoryPayslips")}</option>
            <option value="certificates">{t("categoryCertificates")}</option>
            <option value="company_policies">{t("categoryPolicies")}</option>
            <option value="other">{t("categoryOther")}</option>
          </select>
        </div>

        <div>
          <label
            htmlFor="doc-upload-audience"
            className="block text-sm font-medium text-foreground mb-1"
          >
            {t("audienceScope")}
          </label>
          <select
            id="doc-upload-audience"
            value={audienceType}
            onChange={(e) =>
              setAudienceType(e.target.value as "individual" | "company")
            }
            className="w-full h-9 rounded-md border border-border bg-background px-3 text-sm focus:outline-hidden focus:ring-2 focus:ring-primary"
          >
            <option value="individual">{t("individual")}</option>
            <option value="company">{t("companyWide")}</option>
          </select>
        </div>

        <div>
          <label
            htmlFor="doc-upload-file"
            className="block text-sm font-medium text-foreground mb-1"
          >
            {t("selectFile")}
          </label>
          <input
            id="doc-upload-file"
            type="file"
            required
            accept={DOCUMENT_UPLOAD_ACCEPT}
            aria-describedby="doc-upload-file-hint"
            onChange={(e) => setUploadFile(e.target.files?.[0] ?? null)}
            className="w-full text-sm file:mr-4 file:py-2 file:px-4 file:rounded-md file:border-0 file:text-sm file:font-semibold file:bg-primary file:text-primary-foreground hover:file:bg-primary/90"
          />
          <p
            id="doc-upload-file-hint"
            className="text-xs text-muted-foreground mt-1"
          >
            {t("fileHint")}
          </p>
        </div>

        <Button
          type="submit"
          disabled={uploading || !uploadFile}
          className="w-full"
        >
          {uploading ? t("uploading") : t("upload")}
        </Button>
      </form>
    </div>
  );
}
