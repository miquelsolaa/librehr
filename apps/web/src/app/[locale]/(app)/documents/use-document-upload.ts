"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import {
  precheckDocumentFile,
  type DocumentCategory,
} from "@librehr/contracts";
import { getStoredSession } from "@/lib/auth";
import { getApiClient } from "@/lib/api-client";
import {
  precheckErrorKey,
  readFileAsBase64,
  uploadErrorKey,
} from "@/lib/document-upload";
import type { DocumentMessages } from "./document-messages";

/** Single document upload (DOC-004). */
export function useDocumentUpload({
  setSuccessMsg,
  setErrorMsg,
  onUploaded,
}: DocumentMessages & { onUploaded: () => void }) {
  const t = useTranslations("documents");
  const [title, setTitle] = React.useState("");
  const [category, setCategory] = React.useState<DocumentCategory>("contracts");
  const [audienceType, setAudienceType] = React.useState<
    "individual" | "company"
  >("individual");
  const [uploadFile, setUploadFile] = React.useState<File | null>(null);
  const [uploading, setUploading] = React.useState(false);

  // One Idempotency-Key per upload attempt. It is kept only after a network
  // failure, where the outcome is unknown, and only while the file and the
  // fields are unchanged: a retry then returns the document already stored
  // instead of a second copy, and an edited form never replays an old upload.
  const uploadAttemptRef = React.useRef<{
    key: string;
    fingerprint: string;
  } | null>(null);

  const handleFileUpload = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!uploadFile || !title) return;

    const session = getStoredSession();
    if (!session) {
      setErrorMsg(t("signInRequired"));
      return;
    }

    setErrorMsg(null);
    setSuccessMsg(null);
    // DOC-004: refuse what the API would refuse before reading the file.
    const precheck = precheckDocumentFile(uploadFile);
    if (!precheck.ok) {
      setErrorMsg(t(precheckErrorKey(precheck.reason)));
      return;
    }

    try {
      setUploading(true);
      const fileDataBase64 = await readFileAsBase64(uploadFile);
      const fingerprint = JSON.stringify([
        uploadFile.name,
        uploadFile.size,
        title,
        category,
        audienceType,
      ]);
      const attempt =
        uploadAttemptRef.current?.fingerprint === fingerprint
          ? uploadAttemptRef.current
          : { key: crypto.randomUUID(), fingerprint };
      uploadAttemptRef.current = attempt;
      await getApiClient().uploadDocumentWithKey(
        {
          title,
          category,
          audienceType,
          filename: uploadFile.name,
          mimeType: precheck.mimeType,
          fileDataBase64,
        },
        attempt.key,
      );
      uploadAttemptRef.current = null;

      setSuccessMsg(t("uploadSuccess"));
      setTitle("");
      setUploadFile(null);
      onUploaded();
    } catch (err) {
      // A TypeError is a failed fetch: the upload may or may not have stored
      // the file, so the key stays and a retry replays it. Any other error
      // means nothing was stored, so the next attempt gets a fresh key.
      if (!(err instanceof TypeError)) uploadAttemptRef.current = null;
      setErrorMsg(t(uploadErrorKey(err) ?? "uploadError"));
    } finally {
      setUploading(false);
    }
  };

  return {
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
  };
}

export type DocumentUploadState = ReturnType<typeof useDocumentUpload>;
