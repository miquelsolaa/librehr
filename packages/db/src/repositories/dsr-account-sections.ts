import type { TenantTx } from "../with-tenant.js";
import type {
  DataSubjectAccessToken,
  DataSubjectAccount,
  DataSubjectAcknowledgement,
  DataSubjectDocument,
  DataSubjectInvitation,
  DataSubjectSsoIdentity,
} from "./dsr-subject-types.js";

export const dsrIso = (d: Date | null): string | null =>
  d?.toISOString() ?? null;

/**
 * ADM-004 account and document categories read straight from the tables,
 * reduced to what the person may see: no storage keys, token hashes or other
 * people's ids. Every personal-data column is classified in dsr-coverage.ts.
 */
export class DsrAccountSections {
  /** Login account: profile, verification and role in this organization. */
  async account(
    tx: TenantTx,
    userId: string | null,
  ): Promise<DataSubjectAccount | null> {
    if (!userId) return null;
    const rows = await tx<
      {
        name: string;
        email: string;
        emailVerified: boolean;
        twoFactorEnabled: boolean;
        createdAt: Date;
        role: string | null;
        accessExpiresAt: Date | null;
      }[]
    >`
      SELECT u.name, u.email, u.email_verified AS "emailVerified",
             u.two_factor_enabled AS "twoFactorEnabled", u.created_at AS "createdAt",
             m.role, m.access_expires_at AS "accessExpiresAt"
      FROM users u
      LEFT JOIN memberships m ON m.user_id = u.id
        AND m.organization_id = ${tx.__tenantContext.organizationId}
      WHERE u.id = ${userId}
      LIMIT 1
    `;
    const row = rows[0];
    if (!row) return null;
    return {
      ...row,
      createdAt: row.createdAt.toISOString(),
      accessExpiresAt: dsrIso(row.accessExpiresAt),
    };
  }

  /** Personal access tokens: names, scopes and dates, never the hash. */
  async accessTokens(
    tx: TenantTx,
    userId: string | null,
  ): Promise<DataSubjectAccessToken[]> {
    if (!userId) return [];
    const rows = await tx<
      {
        name: string;
        scopes: string[];
        createdAt: Date;
        lastUsedAt: Date | null;
        expiresAt: Date | null;
      }[]
    >`
      SELECT name, scopes, created_at AS "createdAt",
             last_used_at AS "lastUsedAt", expires_at AS "expiresAt"
      FROM personal_access_tokens
      WHERE user_id = ${userId}
        AND organization_id = ${tx.__tenantContext.organizationId}
      ORDER BY created_at, id
    `;
    return rows.map((r) => ({
      name: r.name,
      scopes: r.scopes,
      createdAt: r.createdAt.toISOString(),
      lastUsedAt: dsrIso(r.lastUsedAt),
      expiresAt: dsrIso(r.expiresAt),
    }));
  }

  async ssoIdentities(
    tx: TenantTx,
    userId: string | null,
  ): Promise<DataSubjectSsoIdentity[]> {
    if (!userId) return [];
    const rows = await tx<
      {
        issuer: string;
        subject: string;
        createdAt: Date;
        lastLoginAt: Date | null;
      }[]
    >`
      SELECT issuer, subject, created_at AS "createdAt", last_login_at AS "lastLoginAt"
      FROM sso_identities
      WHERE user_id = ${userId}
        AND organization_id = ${tx.__tenantContext.organizationId}
      ORDER BY created_at, id
    `;
    return rows.map((r) => ({
      issuer: r.issuer,
      subject: r.subject,
      createdAt: r.createdAt.toISOString(),
      lastLoginAt: dsrIso(r.lastLoginAt),
    }));
  }

  /** Invitations sent to the person's addresses, without the token. */
  async invitations(
    tx: TenantTx,
    emails: readonly string[],
  ): Promise<DataSubjectInvitation[]> {
    const lower = [...new Set(emails.map((e) => e.toLowerCase()))];
    if (lower.length === 0) return [];
    const rows = await tx<
      {
        role: string;
        createdAt: Date;
        expiresAt: Date;
        acceptedAt: Date | null;
        accessExpiresAt: Date | null;
      }[]
    >`
      SELECT role, created_at AS "createdAt", expires_at AS "expiresAt",
             accepted_at AS "acceptedAt", access_expires_at AS "accessExpiresAt"
      FROM invitations
      WHERE lower(email) = ANY(${lower}::text[])
        AND organization_id = ${tx.__tenantContext.organizationId}
      ORDER BY created_at, id
    `;
    return rows.map((r) => ({
      role: r.role,
      createdAt: r.createdAt.toISOString(),
      expiresAt: r.expiresAt.toISOString(),
      acceptedAt: dsrIso(r.acceptedAt),
      accessExpiresAt: dsrIso(r.accessExpiresAt),
    }));
  }

  /**
   * The person's documents with every version still stored, soft-deleted
   * ones included (they are held until purged). Files are downloaded
   * separately; storage keys and uploader ids are not exported.
   */
  async documents(
    tx: TenantTx,
    employeeId: string,
  ): Promise<DataSubjectDocument[]> {
    const docs = await tx<
      {
        id: string;
        title: string;
        category: string;
        description: string | null;
        createdAt: Date;
        updatedAt: Date;
        deletedAt: Date | null;
      }[]
    >`
      SELECT id, title, category, description, created_at AS "createdAt",
             updated_at AS "updatedAt", deleted_at AS "deletedAt"
      FROM documents
      WHERE employee_id = ${employeeId}
        AND organization_id = ${tx.__tenantContext.organizationId}
      ORDER BY created_at, id
    `;
    if (docs.length === 0) return [];
    const versions = await tx<
      {
        documentId: string;
        versionNumber: number;
        filename: string;
        mimeType: string;
        sizeBytes: number;
        sha256Hash: string | null;
        createdAt: Date;
      }[]
    >`
      SELECT document_id AS "documentId", version_number AS "versionNumber",
             filename, mime_type AS "mimeType", size_bytes AS "sizeBytes",
             sha256_hash AS "sha256Hash", created_at AS "createdAt"
      FROM document_versions
      WHERE document_id = ANY(${docs.map((d) => d.id)}::uuid[])
        AND organization_id = ${tx.__tenantContext.organizationId}
      ORDER BY version_number
    `;
    return docs.map((d) => ({
      id: d.id,
      title: d.title,
      category: d.category,
      description: d.description,
      createdAt: d.createdAt.toISOString(),
      updatedAt: d.updatedAt.toISOString(),
      deletedAt: dsrIso(d.deletedAt),
      versions: versions
        .filter((v) => v.documentId === d.id)
        .map((v) => ({
          versionNumber: v.versionNumber,
          filename: v.filename,
          mimeType: v.mimeType,
          sizeBytes: Number(v.sizeBytes),
          sha256Hash: v.sha256Hash,
          createdAt: v.createdAt.toISOString(),
        })),
    }));
  }

  async acknowledgements(
    tx: TenantTx,
    employeeId: string,
  ): Promise<DataSubjectAcknowledgement[]> {
    const rows = await tx<{ documentTitle: string; acknowledgedAt: Date }[]>`
      SELECT d.title AS "documentTitle", a.acknowledged_at AS "acknowledgedAt"
      FROM document_acknowledgements a
      JOIN documents d ON d.id = a.document_id
      WHERE a.employee_id = ${employeeId}
        AND a.organization_id = ${tx.__tenantContext.organizationId}
      ORDER BY a.acknowledged_at, a.id
    `;
    return rows.map((r) => ({
      documentTitle: r.documentTitle,
      acknowledgedAt: r.acknowledgedAt.toISOString(),
    }));
  }
}
