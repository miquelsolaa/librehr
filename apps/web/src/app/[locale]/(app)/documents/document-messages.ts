/** Page-level banners the documents hooks report their outcomes to. */
export interface DocumentMessages {
  setSuccessMsg: (message: string | null) => void;
  setErrorMsg: (message: string | null) => void;
}

export type DocumentsTabId = "list" | "upload" | "bulk" | "templates";
