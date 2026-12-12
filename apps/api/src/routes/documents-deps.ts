// Shared wiring for the document route files: the options, the rate-limited
// auth middleware and the repositories are built once in createDocumentRoutes
// and handed to each file that registers a group of routes on the router.
import type { MiddlewareHandler } from "hono";
import type { Sql } from "postgres";
import type {
  AuditRepository,
  DocumentRepository,
  EmployeeRepository,
  OrganizationRepository,
} from "@librehr/db";
import type { MailPort } from "../ports/mail.js";
import type { MalwareScannerPort } from "../ports/malware-scanner.js";
import type { StoragePort } from "../ports/storage.js";
import type { RateLimitStore } from "../lib/rate-limit-store.js";
import type { DocumentRateLimits } from "./document-rate-limits.js";

export interface DocumentRouteOptions {
  /** Shared store of the rate limits. */
  rateLimitStore: RateLimitStore;
  /** TRUST_PROXY: reverse-proxy hops whose X-Forwarded-For entries are trusted. */
  trustProxy?: number | undefined;
  /** Overrides of DEFAULT_DOCUMENT_RATE_LIMITS (tests). */
  rateLimits?: Partial<DocumentRateLimits> | undefined;
  /** DOC-004: scans each file before it is accepted. */
  malwareScanner: MalwareScannerPort;
  /** NOT-001 (b): mail to the employee a document is uploaded for. */
  mailPort?: MailPort | undefined;
  /** Absolute links in emails; without it no email is sent. */
  appUrl?: string | undefined;
}

export interface DocumentRouteDeps {
  sql: Sql;
  storagePort: StoragePort;
  options: DocumentRouteOptions;
  auth: {
    upload: MiddlewareHandler;
    download: MiddlewareHandler;
    bulkPayslips: MiddlewareHandler;
    render: MiddlewareHandler;
  };
  docRepo: DocumentRepository;
  empRepo: EmployeeRepository;
  orgRepo: OrganizationRepository;
  auditRepo: AuditRepository;
}

/** The JSON shape of a document: dates as ISO strings. */
export function serializeDocument<
  T extends { createdAt: Date; updatedAt: Date },
>(
  document: T,
): Omit<T, "createdAt" | "updatedAt"> & {
  createdAt: string;
  updatedAt: string;
} {
  return {
    ...document,
    createdAt: document.createdAt.toISOString(),
    updatedAt: document.updatedAt.toISOString(),
  };
}
