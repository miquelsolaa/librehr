"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { ROLE_PERMISSIONS, type DocumentItem } from "@librehr/contracts";
import { getStoredSession } from "@/lib/auth";
import { getApiClient } from "@/lib/api-client";
import type { DocumentMessages } from "./document-messages";

/** The document list (DOC-001): load, filter, acknowledge and delete. */
export function useDocuments({ setErrorMsg }: DocumentMessages) {
  const t = useTranslations("documents");
  const [documents, setDocuments] = React.useState<DocumentItem[]>([]);
  // Deletion is confirmed in a ConfirmDialog, not a native confirm().
  const [pendingDocumentDelete, setPendingDocumentDelete] =
    React.useState<DocumentItem | null>(null);
  const [canManageDocuments, setCanManageDocuments] = React.useState(false);
  const [loading, setLoading] = React.useState(true);
  const [loadError, setLoadError] = React.useState<
    "signInRequired" | "loadError" | null
  >(null);
  const [categoryFilter, setCategoryFilter] = React.useState<string>("all");

  // Document acknowledgements (DOC-006)
  const [acknowledgedDocs, setAcknowledgedDocs] = React.useState<Set<string>>(
    new Set(),
  );

  // In flight per document: a second click must not send a second request.
  const acknowledgingRef = React.useRef(new Set<string>());
  const [acknowledging, setAcknowledging] = React.useState<Set<string>>(
    new Set(),
  );

  const handleAcknowledge = async (docId: string) => {
    const session = getStoredSession();
    if (!session) {
      setErrorMsg(t("signInRequired"));
      return;
    }
    if (acknowledgingRef.current.has(docId)) return;
    acknowledgingRef.current.add(docId);
    setAcknowledging(new Set(acknowledgingRef.current));
    try {
      const client = getApiClient();
      await client.acknowledgeDocument(docId);
      setAcknowledgedDocs((prev) => new Set([...prev, docId]));
    } catch {
      setErrorMsg(t("acknowledgeError"));
    } finally {
      acknowledgingRef.current.delete(docId);
      setAcknowledging(new Set(acknowledgingRef.current));
    }
  };

  const fetchDocuments = React.useCallback(async () => {
    const session = getStoredSession();
    setCanManageDocuments(
      (ROLE_PERMISSIONS[session?.role ?? ""] ?? []).some(
        (entry) =>
          entry.permission === "document.write" &&
          entry.scope === "organization",
      ),
    );
    if (!session) {
      setDocuments([]);
      setLoadError("signInRequired");
      setLoading(false);
      return;
    }

    try {
      setLoading(true);
      setLoadError(null);
      const client = getApiClient();
      const params =
        categoryFilter !== "all" ? { category: categoryFilter } : undefined;
      const res = await client.listDocuments(params);
      setDocuments(res);
    } catch {
      setDocuments([]);
      setLoadError("loadError");
    } finally {
      setLoading(false);
    }
  }, [categoryFilter]);

  React.useEffect(() => {
    void fetchDocuments();
  }, [fetchDocuments]);

  const handleDelete = async (id: string) => {
    const session = getStoredSession();
    if (!session) {
      setErrorMsg(t("signInRequired"));
      return;
    }

    try {
      const client = getApiClient();
      await client.deleteDocument(id);
      void fetchDocuments();
    } catch {
      setErrorMsg(t("deleteError"));
    }
  };

  return {
    documents,
    setDocuments,
    pendingDocumentDelete,
    setPendingDocumentDelete,
    canManageDocuments,
    loading,
    loadError,
    categoryFilter,
    setCategoryFilter,
    acknowledgedDocs,
    acknowledging,
    handleAcknowledge,
    fetchDocuments,
    handleDelete,
  };
}

export type DocumentsState = ReturnType<typeof useDocuments>;
