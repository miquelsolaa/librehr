import {
  EnvelopeError,
  openEnvelope,
  sealEnvelope,
  type EnvelopeErrorCode,
} from "./envelope.js";

/**
 * Where an envelope-encrypted value lives. The context (AAD) names the column
 * and its row, so a ciphertext copied to another row, column or organization
 * no longer decrypts (EMP-004).
 *
 * The pending and active TOTP secrets of a user share one context on purpose:
 * enabling 2FA promotes the pending ciphertext to the active column in a
 * single UPDATE, and both hold the same secret of the same user.
 */
export type EncryptedColumnRef =
  | {
      table: "employees";
      column: "national_id_encrypted" | "iban_encrypted";
      organizationId: string;
      rowId: string;
    }
  | {
      table: "sso_configurations";
      column: "client_secret";
      organizationId: string;
      rowId: string;
    }
  | {
      table: "users";
      column: "two_factor_secret";
      rowId: string;
    }
  | {
      // The HMAC signing secret of an outbound webhook (SEC-5, D-7).
      table: "webhooks";
      column: "secret";
      organizationId: string;
      rowId: string;
    };

/** The envelope context (AAD) of a column value. */
export function encryptedColumnContext(ref: EncryptedColumnRef): string {
  const scope =
    "organizationId" in ref ? `${ref.organizationId}:${ref.rowId}` : ref.rowId;
  return `${ref.table}.${ref.column}:${scope}`;
}

/**
 * A stored column value could not be decrypted (wrong row or column, unknown
 * key, tampered value). It carries the table, column and row id so the API
 * can log where it happened; the message never carries the value. The API
 * answers with a generic 500 (decision D8).
 */
export class EncryptedColumnError extends EnvelopeError {
  readonly table: string;
  readonly column: string;
  readonly rowId: string;

  constructor(code: EnvelopeErrorCode, ref: EncryptedColumnRef) {
    super(code, `Cannot decrypt ${ref.table}.${ref.column}`);
    this.name = "EncryptedColumnError";
    this.table = ref.table;
    this.column = ref.column;
    this.rowId = ref.rowId;
  }
}

/** Encrypts a column value as a version 2 envelope bound to its row. */
export function sealColumn(plaintext: string, ref: EncryptedColumnRef): string {
  return sealEnvelope(plaintext, encryptedColumnContext(ref));
}

/**
 * Decrypts a column value (version 1 or 2). A failure is rethrown as an
 * {@link EncryptedColumnError} naming the column and row.
 */
export function openColumn(stored: string, ref: EncryptedColumnRef): string {
  try {
    return openEnvelope(stored, encryptedColumnContext(ref));
  } catch (err) {
    if (err instanceof EnvelopeError) {
      throw new EncryptedColumnError(err.code, ref);
    }
    throw err;
  }
}

/**
 * The envelope version of a stored value: 2 for a context-bound envelope, 1
 * for a legacy envelope without AAD, null for anything else (plaintext).
 */
export function storedEnvelopeVersion(stored: string): 1 | 2 | null {
  if (!stored.trimStart().startsWith("{")) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(stored);
  } catch {
    return null;
  }
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    !("encryptedDek" in parsed) ||
    !("ciphertext" in parsed)
  ) {
    return null;
  }
  return (parsed as { v?: unknown }).v === 2 ? 2 : 1;
}
