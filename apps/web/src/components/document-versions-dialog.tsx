"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { History } from "lucide-react";
import { z } from "zod";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@librehr/ui";
import {
  DOCUMENT_UPLOAD_ACCEPT,
  DocumentItemSchema,
  DocumentVersionItemSchema,
  precheckDocumentFile,
  type DocumentItem,
  type DocumentVersionItem,
} from "@librehr/contracts";
import { DocumentFileDownload } from "@/components/document-file-download";
import { apiClient } from "@/lib/api-client";
import {
  precheckErrorKey,
  readFileAsBase64,
  uploadErrorKey,
} from "@/lib/document-upload";

type Props = {
  document: DocumentItem;
  onReplaced: (document: DocumentItem) => void;
};

const HistorySchema = z.array(DocumentVersionItemSchema);

export function DocumentVersionsDialog(props: Props) {
  const t = useTranslations("documents");
  const label = t("openVersions", { title: props.document.title });
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="min-h-11"
          aria-label={label}
          title={label}
        >
          <History className="h-4 w-4" aria-hidden="true" />
        </Button>
      </DialogTrigger>
      <DialogContent size="panel">
        <DialogHeader>
          <DialogTitle>{t("versionsTitle")}</DialogTitle>
          <DialogDescription>{props.document.title}</DialogDescription>
        </DialogHeader>
        <VersionHistory {...props} />
      </DialogContent>
    </Dialog>
  );
}

function VersionHistory({ document, onReplaced }: Props) {
  const t = useTranslations("documents");
  const formatter = useFormatter();
  const inputRef = useRef<HTMLInputElement>(null);
  const [versions, setVersions] = useState<DocumentVersionItem[] | null>(null);
  const [revision, setRevision] = useState(0);
  const [historyFailed, setHistoryFailed] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    let current = true;
    void apiClient.listDocumentVersions(document.id).then(
      (data) => {
        if (!current) return;
        const parsed = HistorySchema.safeParse(data);
        if (parsed.success) setVersions(parsed.data);
        else setHistoryFailed(true);
      },
      () => {
        if (current) setHistoryFailed(true);
      },
    );
    return () => {
      current = false;
    };
  }, [document.id, revision]);

  function reload() {
    setHistoryFailed(false);
    setRevision((value) => value + 1);
  }

  async function replace(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const file = inputRef.current?.files?.[0];
    if (!file || pending) return;

    setError(null);
    setSaved(false);
    const checked = precheckDocumentFile(file);
    if (!checked.ok) {
      setError(t(precheckErrorKey(checked.reason)));
      return;
    }
    setPending(true);
    try {
      const result = await apiClient.replaceDocument(document.id, {
        filename: file.name,
        mimeType: checked.mimeType,
        fileDataBase64: await readFileAsBase64(file),
      });
      onReplaced(DocumentItemSchema.parse(result));
      if (inputRef.current) inputRef.current.value = "";
      setSaved(true);
      reload();
    } catch (problem) {
      setError(t(uploadErrorKey(problem) ?? "uploadError"));
    } finally {
      setPending(false);
    }
  }

  return (
    <>
      <form
        className="space-y-3 border-b border-border pb-4"
        onSubmit={replace}
      >
        <label className="grid gap-1 text-sm">
          {t("replacementFile")}
          <input
            ref={inputRef}
            name="replacement"
            type="file"
            accept={DOCUMENT_UPLOAD_ACCEPT}
            className="min-h-11 w-full rounded-input border border-border p-2 text-base"
            required
            disabled={pending}
          />
        </label>
        <Button type="submit" disabled={pending}>
          {t(pending ? "uploading" : "replaceDocument")}
        </Button>
        {saved && (
          <p role="status" className="text-sm text-foreground">
            {t("replacementSaved")}
          </p>
        )}
      </form>
      {error && (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
      {historyFailed ? (
        <div className="space-y-2">
          <p role="alert" className="text-sm text-danger">
            {t("versionsError")}
          </p>
          <Button type="button" variant="outline" onClick={reload}>
            {t("retry")}
          </Button>
        </div>
      ) : versions === null ? (
        <p role="status" className="text-sm text-muted-foreground">
          {t("loading")}
        </p>
      ) : versions.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("versionsEmpty")}</p>
      ) : (
        <ol className="divide-y divide-border">
          {versions.map((version) => (
            <li
              key={version.id}
              className="flex items-start justify-between gap-2 py-3"
            >
              <div className="min-w-0">
                <p className="break-all font-medium">{version.filename}</p>
                <p className="text-sm text-muted-foreground">
                  {t("versionNumber", { version: version.versionNumber })}{" "}
                  <time dateTime={version.createdAt}>
                    {formatter.dateTime(new Date(version.createdAt), {
                      dateStyle: "medium",
                    })}
                  </time>
                </p>
              </div>
              <DocumentFileDownload
                documentId={document.id}
                title={version.filename}
                version={version.versionNumber}
                onError={setError}
              />
            </li>
          ))}
        </ol>
      )}
    </>
  );
}
