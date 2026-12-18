"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import {
  DOCUMENTS_MAX_PAGE_SIZE,
  ROLE_PERMISSIONS,
  type DocumentItem,
} from "@librehr/contracts";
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
  // The API answers one page at a time (newest first); a full page means
  // there may be more.
  const [pagesLoaded, setPagesLoaded] = React.useState(0);
  const [hasMore, setHasMore] = React.useState(false);
  const [loadingMore, setLoadingMore] = React.useState(false);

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
      const res = await client.listDocuments(listParams(categoryFilter, 1));
      setDocuments(res);
      setPagesLoaded(1);
      setHasMore(res.length === DOCUMENTS_MAX_PAGE_SIZE);
    } catch {
      setDocuments([]);
      setHasMore(false);
      setLoadError("loadError");
    } finally {
      setLoading(false);
    }
  }, [categoryFilter]);

  React.useEffect(() => {
    void fetchDocuments();
  }, [fetchDocuments]);

  const loadMore = async () => {
    if (loadingMore) return;
    setLoadingMore(true);
    try {
      const page = pagesLoaded + 1;
      const res = await getApiClient().listDocuments(
        listParams(categoryFilter, page),
      );
      // A document uploaded meanwhile shifts the pages: skip repeats.
      setDocuments((current) => {
        const seen = new Set(current.map((doc) => doc.id));
        return [...current, ...res.filter((doc) => !seen.has(doc.id))];
      });
      setPagesLoaded(page);
      setHasMore(res.length === DOCUMENTS_MAX_PAGE_SIZE);
    } catch {
      setErrorMsg(t("loadMoreError"));
    } finally {
      setLoadingMore(false);
    }
  };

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
    hasMore,
    loadingMore,
    loadMore,
  };
}

function listParams(categoryFilter: string, page: number) {
  return {
    ...(categoryFilter !== "all" ? { category: categoryFilter } : {}),
    page,
    pageSize: DOCUMENTS_MAX_PAGE_SIZE,
  };
}

export type DocumentsState = ReturnType<typeof useDocuments>;
