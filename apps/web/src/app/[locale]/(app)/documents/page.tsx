"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import {
  FileText,
  Upload,
  FileSpreadsheet,
  CheckCircle2,
  AlertCircle,
  FileSignature,
} from "lucide-react";
import { Button, PageHeader } from "@librehr/ui";
import { BulkUploadPanel } from "./bulk-upload-panel";
import type { DocumentsTabId } from "./document-messages";
import { DocumentsTab } from "./documents-tab";
import { TemplatesTab } from "./templates-tab";
import { UploadPanel } from "./upload-panel";
import { useBulkUpload } from "./use-bulk-upload";
import { useDocumentUpload } from "./use-document-upload";
import { useDocuments } from "./use-documents";
import { useTemplates } from "./use-templates";

export default function DocumentsPage() {
  const t = useTranslations("documents");
  const [activeTab, setActiveTab] = React.useState<DocumentsTabId>("list");
  const [successMsg, setSuccessMsg] = React.useState<string | null>(null);
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null);
  const messages = { setSuccessMsg, setErrorMsg };

  // State lives here, not in the tabs, so a form survives a change of tab.
  const docs = useDocuments(messages);
  const { canManageDocuments, fetchDocuments } = docs;
  const upload = useDocumentUpload({
    ...messages,
    onUploaded: () => {
      setActiveTab("list");
      void fetchDocuments();
    },
  });
  const bulk = useBulkUpload({
    ...messages,
    onPublished: (complete) => {
      if (complete) setActiveTab("list");
      void fetchDocuments();
    },
  });
  const tpl = useTemplates({
    ...messages,
    active: activeTab === "templates",
    fetchDocuments,
  });

  return (
    <div className="space-y-6">
      <PageHeader
        title={t("title")}
        description={t("subtitle")}
        actions={
          <>
            <Button
              variant={activeTab === "list" ? "default" : "outline"}
              aria-pressed={activeTab === "list"}
              size="sm"
              onClick={() => setActiveTab("list")}
            >
              <FileText className="h-4 w-4 mr-1.5" aria-hidden="true" />
              {t("title")}
            </Button>
            <Button
              variant={activeTab === "upload" ? "default" : "outline"}
              aria-pressed={activeTab === "upload"}
              size="sm"
              onClick={() => setActiveTab("upload")}
            >
              <Upload className="h-4 w-4 mr-1.5" aria-hidden="true" />
              {t("upload")}
            </Button>
            <Button
              variant={activeTab === "bulk" ? "default" : "outline"}
              aria-pressed={activeTab === "bulk"}
              size="sm"
              onClick={() => setActiveTab("bulk")}
            >
              <FileSpreadsheet className="h-4 w-4 mr-1.5" aria-hidden="true" />
              {t("bulkPayslips")}
            </Button>
            {canManageDocuments && (
              <Button
                variant={activeTab === "templates" ? "default" : "outline"}
                aria-pressed={activeTab === "templates"}
                size="sm"
                onClick={() => setActiveTab("templates")}
              >
                <FileSignature className="h-4 w-4 mr-1.5" aria-hidden="true" />
                {t("templatesTab")}
              </Button>
            )}
          </>
        }
      />

      {successMsg && (
        <div className="rounded-lg border border-success/30 bg-success/10 p-4 text-success flex items-center gap-2">
          <CheckCircle2 className="h-5 w-5 shrink-0" />
          <span className="text-sm font-medium">{successMsg}</span>
        </div>
      )}

      {errorMsg && (
        <div
          role="alert"
          className="rounded-lg border border-danger/30 bg-danger/10 p-4 text-danger flex items-center gap-2"
        >
          <AlertCircle className="h-5 w-5 shrink-0" />
          <span className="text-sm font-medium">{errorMsg}</span>
        </div>
      )}

      {activeTab === "list" && (
        <DocumentsTab docs={docs} setErrorMsg={setErrorMsg} />
      )}

      {activeTab === "upload" && <UploadPanel upload={upload} />}

      {activeTab === "bulk" && <BulkUploadPanel bulk={bulk} />}

      {/* Templates Tab (DOC-007) */}
      {activeTab === "templates" && <TemplatesTab tpl={tpl} />}
    </div>
  );
}
