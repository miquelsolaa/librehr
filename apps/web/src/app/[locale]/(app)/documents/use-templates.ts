"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import type { DocumentTemplate } from "@librehr/contracts";
import { getStoredSession } from "@/lib/auth";
import { getApiClient } from "@/lib/api-client";
import { useEmployeeSearch } from "@/lib/use-employee-search";
import type { DocumentMessages } from "./document-messages";

/**
 * Document templates (DOC-007): the list, the "new template" form and the
 * "generate for an employee" dialog. Loads while `active`.
 */
export function useTemplates({
  setSuccessMsg,
  setErrorMsg,
  active,
  fetchDocuments,
}: DocumentMessages & { active: boolean; fetchDocuments: () => unknown }) {
  const t = useTranslations("documents");
  const [templates, setTemplates] = React.useState<DocumentTemplate[]>([]);
  const [templatesLoading, setTemplatesLoading] = React.useState(false);
  const [templateLoadError, setTemplateLoadError] = React.useState(false);
  const [isNewTemplateOpen, setIsNewTemplateOpen] = React.useState(false);
  const [newTemplateName, setNewTemplateName] = React.useState("");
  const [newTemplateCategory, setNewTemplateCategory] =
    React.useState("certificates");
  const [newTemplateContent, setNewTemplateContent] = React.useState("");
  const [isGeneratingOpen, setIsGeneratingOpen] = React.useState(false);
  const [selectedTemplate, setSelectedTemplate] =
    React.useState<DocumentTemplate | null>(null);
  const [selectedEmployeeId, setSelectedEmployeeId] = React.useState("");
  const [renderedPreview, setRenderedPreview] = React.useState<string | null>(
    null,
  );
  const [saveAsDoc, setSaveAsDoc] = React.useState(true);
  const [isTemplateSubmitting, setIsTemplateSubmitting] = React.useState(false);
  const [pendingTemplateDelete, setPendingTemplateDelete] =
    React.useState<DocumentTemplate | null>(null);

  const fetchTemplates = React.useCallback(async () => {
    const session = getStoredSession();
    if (!session) {
      setErrorMsg(t("signInRequired"));
      return;
    }
    try {
      setTemplatesLoading(true);
      setTemplateLoadError(false);
      const client = getApiClient();
      setTemplates(await client.listDocumentTemplates());
    } catch {
      setTemplates([]);
      setTemplateLoadError(true);
    } finally {
      setTemplatesLoading(false);
    }
  }, [t]);

  // The generate dialog searches the whole directory, not one page of it.
  const employeeDirectory = useEmployeeSearch(isGeneratingOpen);
  const selectEmployee = React.useCallback((employeeId: string) => {
    setSelectedEmployeeId(employeeId);
    setRenderedPreview(null);
  }, []);

  React.useEffect(() => {
    if (active) void fetchTemplates();
  }, [active, fetchTemplates]);

  const handleCreateTemplate = async (e: React.FormEvent) => {
    e.preventDefault();
    const session = getStoredSession();
    if (!session) {
      setErrorMsg(t("signInRequired"));
      return;
    }
    if (!newTemplateName || !newTemplateContent) return;

    try {
      setIsTemplateSubmitting(true);
      const client = getApiClient();
      await client.createDocumentTemplate({
        name: newTemplateName.trim(),
        category: newTemplateCategory,
        content: newTemplateContent,
      });

      setIsNewTemplateOpen(false);
      setNewTemplateName("");
      setNewTemplateContent("");
      setSuccessMsg(t("templateCreatedSuccess"));
      void fetchTemplates();
    } catch {
      setErrorMsg(t("templateCreateError"));
    } finally {
      setIsTemplateSubmitting(false);
    }
  };

  const closeGenerateDialog = () => {
    setIsGeneratingOpen(false);
    setSelectedTemplate(null);
    setRenderedPreview(null);
  };

  const handleRenderPreview = async () => {
    if (!selectedTemplate || !selectedEmployeeId) return;
    const session = getStoredSession();
    if (!session) {
      setErrorMsg(t("signInRequired"));
      return;
    }

    try {
      setIsTemplateSubmitting(true);
      const client = getApiClient();
      const res = await client.renderDocumentTemplate(selectedTemplate.id, {
        employeeId: selectedEmployeeId,
        saveAsDocument: saveAsDoc,
      });

      setRenderedPreview(res.renderedContent);
      if (saveAsDoc && res.documentId) {
        setSuccessMsg(t("documentGeneratedSuccess"));
        void fetchDocuments();
      }
    } catch {
      setErrorMsg(t("documentGenerateError"));
    } finally {
      setIsTemplateSubmitting(false);
    }
  };

  const handleDeleteTemplate = async (templateId: string) => {
    const session = getStoredSession();
    if (!session) {
      setErrorMsg(t("signInRequired"));
      return;
    }

    try {
      const client = getApiClient();
      await client.deleteDocumentTemplate(templateId);
      void fetchTemplates();
      setSuccessMsg(t("templateDeletedSuccess"));
    } catch {
      setErrorMsg(t("templateDeleteError"));
    }
  };

  return {
    templates,
    templatesLoading,
    templateLoadError,
    fetchTemplates,
    isNewTemplateOpen,
    setIsNewTemplateOpen,
    newTemplateName,
    setNewTemplateName,
    newTemplateCategory,
    setNewTemplateCategory,
    newTemplateContent,
    setNewTemplateContent,
    isGeneratingOpen,
    setIsGeneratingOpen,
    selectedTemplate,
    setSelectedTemplate,
    selectedEmployeeId,
    selectEmployee,
    renderedPreview,
    setRenderedPreview,
    saveAsDoc,
    setSaveAsDoc,
    isTemplateSubmitting,
    pendingTemplateDelete,
    setPendingTemplateDelete,
    employeeDirectory,
    handleCreateTemplate,
    closeGenerateDialog,
    handleRenderPreview,
    handleDeleteTemplate,
  };
}

export type TemplatesState = ReturnType<typeof useTemplates>;
