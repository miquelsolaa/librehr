import type { AuthUser, ListEmployeesResponse } from "@librehr/contracts";

export const PAGE_SIZE = 20;

export type DirectoryError = "signInRequired" | "loadError";
export type DirectoryViewer = Pick<AuthUser, "id" | "organizationId">;
export type InitialDirectory =
  | "browser"
  | "signedOut"
  | "unavailable"
  | { viewer: DirectoryViewer; page: ListEmployeesResponse | null };
