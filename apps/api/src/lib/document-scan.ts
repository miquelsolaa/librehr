import type { Sql } from "postgres";
import {
  MALWARE_DETECTED_CODE,
  MALWARE_SCAN_UNAVAILABLE_CODE,
  type AuthUser,
} from "@librehr/contracts";
import { AuditRepository, withTenant } from "@librehr/db";
import { AppError } from "../errors/index.js";
import { logger } from "../middleware/logger.js";
import type { DecodedUpload, UploadRejection } from "./document-upload.js";
import type {
  MalwareScannerPort,
  MalwareScanResult,
} from "../ports/malware-scanner.js";

/** 422: the malware scan flagged the uploaded file; nothing was stored. */
export class MalwareDetectedError extends AppError {
  constructor() {
    super({
      status: 422,
      title: "Malware detected",
      code: MALWARE_DETECTED_CODE,
      detail: "The file was rejected by the malware scan and was not stored",
    });
  }
}

/** 503: the scanner gave no verdict, so the upload fails closed. */
export class MalwareScanUnavailableError extends AppError {
  constructor() {
    super({
      status: 503,
      title: "Service Unavailable",
      code: MALWARE_SCAN_UNAVAILABLE_CODE,
      detail: "The malware scan is unavailable; try the upload again later",
    });
  }
}

/** Where a rejected file came from, recorded in the audit entry. */
export type ScanSource = "upload" | "bulk_payslips";

const auditRepo = new AuditRepository();

/**
 * Scans files before they are accepted (DOC-004). A scanner failure throws
 * MalwareScanUnavailableError (fail closed). Results keep the input order.
 */
export async function scanFiles(
  scanner: MalwareScannerPort,
  files: readonly Buffer[],
): Promise<MalwareScanResult[]> {
  const results: MalwareScanResult[] = [];
  for (const file of files) {
    try {
      results.push(await scanner.scan(file));
    } catch (err) {
      const e = err as { reason?: unknown; code?: unknown } | null;
      logger.error({
        msg: "Malware scan failed; upload refused",
        scanner: scanner.name,
        reason: String(e?.reason ?? e?.code ?? "unknown"),
      });
      throw new MalwareScanUnavailableError();
    }
  }
  return results;
}

/**
 * Records rejected files in the audit log, in its own transaction so the
 * entry survives the refused request. Only the scanner, the source, a count
 * and the signature names are kept: no filename, title or person, which can
 * identify an employee.
 */
export async function auditMalwareRejection(
  sql: Sql,
  user: AuthUser,
  scanner: MalwareScannerPort,
  source: ScanSource,
  signatures: readonly string[],
): Promise<void> {
  await withTenant(
    sql,
    { organizationId: user.organizationId, userId: user.id },
    (tx) =>
      auditRepo.log(tx, {
        actorId: user.id,
        action: "document.malware_rejected",
        resourceType: "document",
        metadata: {
          scanner: scanner.name,
          source,
          rejectedCount: signatures.length,
          signatures: [...new Set(signatures)].slice(0, 10),
        },
      }),
  );
}

/**
 * Single upload: throws MalwareDetectedError, after auditing, when the file
 * is flagged; returns when it is clean.
 */
export async function assertUploadClean(
  sql: Sql,
  user: AuthUser,
  scanner: MalwareScannerPort,
  file: Buffer,
): Promise<void> {
  const [result] = await scanFiles(scanner, [file]);
  if (result?.infected) {
    await auditMalwareRejection(sql, user, scanner, "upload", [
      result.signature,
    ]);
    throw new MalwareDetectedError();
  }
}

/**
 * Bulk upload: scans every decoded file and turns flagged ones into
 * rejections, so they are reported as rejected and never stored (DOC-005),
 * while clean files carry on. Flagged files are audited once per request.
 */
export async function rejectInfectedUploads(
  sql: Sql,
  user: AuthUser,
  scanner: MalwareScannerPort,
  uploads: readonly (DecodedUpload | UploadRejection)[],
): Promise<(DecodedUpload | UploadRejection)[]> {
  const decoded = uploads.flatMap((u) => (u.ok ? [u] : []));
  const results = await scanFiles(
    scanner,
    decoded.map((u) => u.bytes),
  );
  const verdicts = new Map(decoded.map((u, i) => [u, results[i]]));
  const signatures: string[] = [];
  const checked = uploads.map((u): DecodedUpload | UploadRejection => {
    const verdict = u.ok ? verdicts.get(u) : undefined;
    if (!verdict?.infected) return u;
    signatures.push(verdict.signature);
    return {
      ok: false,
      status: 422,
      code: MALWARE_DETECTED_CODE,
      title: "Malware detected",
      detail: "Rejected by the malware scan",
    };
  });
  if (signatures.length > 0) {
    await auditMalwareRejection(
      sql,
      user,
      scanner,
      "bulk_payslips",
      signatures,
    );
  }
  return checked;
}
