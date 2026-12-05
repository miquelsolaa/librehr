"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Download } from "lucide-react";
import { Button } from "@librehr/ui";
import {
  DocumentDownloadSchema,
  type DocumentDownload,
} from "@librehr/contracts";
import { apiClient } from "@/lib/api-client";
import { saveBlob } from "@/lib/time-export";

export function DocumentFileDownload({
  documentId,
  title,
  version,
  onError,
}: {
  documentId: string;
  title: string;
  version?: number;
  onError: (message: string | null) => void;
}) {
  const t = useTranslations("documents");
  const [pending, setPending] = useState(false);
  const label =
    version === undefined
      ? t("downloadDocument", { title })
      : t("downloadVersion", { version });

  async function download() {
    setPending(true);
    onError(null);
    try {
      const file: DocumentDownload = DocumentDownloadSchema.parse(
        version === undefined
          ? await apiClient.downloadDocument(documentId)
          : await apiClient.downloadDocumentVersion(documentId, version),
      );
      const bytes = Uint8Array.from(atob(file.fileDataBase64), (char) =>
        char.charCodeAt(0),
      );
      saveBlob(new Blob([bytes], { type: file.mimeType }), file.filename);
    } catch {
      onError(t("downloadError"));
    } finally {
      setPending(false);
    }
  }

  return (
    <Button
      variant="ghost"
      size="sm"
      className="min-h-11"
      type="button"
      aria-label={label}
      title={label}
      disabled={pending}
      onClick={() => void download()}
    >
      <Download className="h-4 w-4" aria-hidden="true" />
      {version !== undefined && t("download")}
    </Button>
  );
}
