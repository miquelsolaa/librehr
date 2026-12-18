"use client";

import { useTranslations } from "next-intl";
import { CheckCircle2, FileText, Trash2, Users } from "lucide-react";
import { Button, ConfirmDialog } from "@librehr/ui";
import { DocumentFileDownload } from "@/components/document-file-download";
import { DocumentVersionsDialog } from "@/components/document-versions-dialog";
import { localIsoDate } from "@/lib/format";
import { useCategoryLabel } from "./use-category-label";
import type { DocumentsState } from "./use-documents";

/** The document list with its category filter and row actions. */
export function DocumentsTab({
  docs,
  setErrorMsg,
}: {
  docs: DocumentsState;
  setErrorMsg: (message: string | null) => void;
}) {
  const t = useTranslations("documents");
  const categoryLabel = useCategoryLabel();
  const {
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
  } = docs;

  return (
    <>
      <div className="space-y-4">
        {/* Filters */}
        <div className="flex items-center gap-2">
          <select
            aria-label={t("selectCategory")}
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value)}
            className="h-9 rounded-md border border-border bg-background px-3 text-sm focus:outline-hidden focus:ring-2 focus:ring-primary"
          >
            <option value="all">{t("filterAll")}</option>
            <option value="contracts">{t("categoryContracts")}</option>
            <option value="payslips">{t("categoryPayslips")}</option>
            <option value="certificates">{t("categoryCertificates")}</option>
            <option value="company_policies">{t("categoryPolicies")}</option>
            <option value="other">{t("categoryOther")}</option>
          </select>
        </div>

        {/* Documents Table */}
        <div className="overflow-hidden rounded-lg border border-border bg-surface">
          {loading ? (
            <div className="p-8 text-center text-sm text-muted-foreground">
              {t("loading")}
            </div>
          ) : loadError ? (
            <div role="alert" className="space-y-3 p-8 text-center text-sm">
              <p>{t(loadError)}</p>
              {loadError === "loadError" && (
                <Button variant="outline" onClick={() => void fetchDocuments()}>
                  {t("retry")}
                </Button>
              )}
            </div>
          ) : documents.length === 0 ? (
            <div className="p-12 text-center text-sm text-muted-foreground">
              {t("empty")}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-border bg-surface text-xs font-medium text-muted-foreground uppercase">
                  <tr>
                    <th className="px-4 py-3">{t("colTitle")}</th>
                    <th className="px-4 py-3">{t("colCategory")}</th>
                    <th className="px-4 py-3">{t("colEmployee")}</th>
                    <th className="px-4 py-3">{t("colDate")}</th>
                    <th className="px-4 py-3">{t("colSize")}</th>
                    <th className="px-4 py-3 text-right">{t("colActions")}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {documents.map((doc) => (
                    <tr key={doc.id} className="hover:bg-surface">
                      <td className="px-4 py-3 font-medium text-foreground">
                        <div className="flex items-center gap-2">
                          <FileText className="h-4 w-4 text-primary shrink-0" />
                          <div>
                            <div>{doc.title}</div>
                            <div className="text-xs text-muted-foreground">
                              {doc.latestFilename}
                            </div>
                          </div>
                        </div>
                      </td>
                      <td className="px-4 py-3 text-muted-foreground">
                        {categoryLabel(doc.category)}
                      </td>
                      <td className="px-4 py-3 text-muted-foreground">
                        {doc.employeeName ? (
                          <span className="flex items-center gap-1">
                            <Users className="h-3.5 w-3.5" />
                            {doc.employeeName}
                          </span>
                        ) : (
                          <span className="inline-flex items-center px-2 py-0.5 rounded-sm text-xs font-medium bg-info/10 text-info">
                            {t("companyWide")}
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-muted-foreground">
                        {localIsoDate(new Date(doc.createdAt))}
                      </td>
                      <td className="px-4 py-3 text-muted-foreground">
                        {(doc.latestSizeBytes / 1024).toFixed(1)} KB
                      </td>
                      <td className="px-4 py-3 text-right">
                        <div className="flex items-center justify-end gap-2">
                          {(doc.category === "company_policies" ||
                            !doc.employeeName) &&
                            (acknowledgedDocs.has(doc.id) ? (
                              <span className="inline-flex items-center gap-1 text-xs text-success bg-success/10 px-2 py-1 rounded-sm font-medium">
                                <CheckCircle2 className="h-3.5 w-3.5" />
                                <span>{t("acknowledged")}</span>
                              </span>
                            ) : (
                              <Button
                                size="sm"
                                variant="outline"
                                className="h-7 text-xs gap-1 text-primary border-primary/30 hover:bg-primary/10"
                                disabled={acknowledging.has(doc.id)}
                                onClick={() => void handleAcknowledge(doc.id)}
                              >
                                <CheckCircle2 className="h-3.5 w-3.5" />
                                <span>{t("acknowledge")}</span>
                              </Button>
                            ))}
                          <DocumentFileDownload
                            documentId={doc.id}
                            title={doc.title}
                            onError={setErrorMsg}
                          />
                          {canManageDocuments && (
                            <DocumentVersionsDialog
                              document={doc}
                              onReplaced={(updated) =>
                                setDocuments((items) =>
                                  items.map((item) =>
                                    item.id === updated.id
                                      ? { ...item, ...updated }
                                      : item,
                                  ),
                                )
                              }
                            />
                          )}
                          <Button
                            variant="ghost"
                            size="sm"
                            className="h-8 px-2 text-danger hover:text-danger"
                            aria-label={t("deleteDocument", {
                              title: doc.title,
                            })}
                            onClick={() => setPendingDocumentDelete(doc)}
                          >
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
        {hasMore && !loading && !loadError && (
          <Button
            type="button"
            variant="outline"
            disabled={loadingMore}
            onClick={() => void loadMore()}
          >
            {loadingMore ? t("loading") : t("loadMore")}
          </Button>
        )}
      </div>
      <ConfirmDialog
        open={pendingDocumentDelete !== null}
        onOpenChange={(open) => {
          if (!open) setPendingDocumentDelete(null);
        }}
        title={t("deleteConfirm")}
        description={pendingDocumentDelete?.title ?? ""}
        confirmText={t("delete")}
        cancelText={t("cancel")}
        onConfirm={() => {
          // Close at once: a failure is reported inline on the page.
          const target = pendingDocumentDelete;
          setPendingDocumentDelete(null);
          if (target) void handleDelete(target.id);
        }}
      />
    </>
  );
}
