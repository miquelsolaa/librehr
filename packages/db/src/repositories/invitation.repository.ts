import crypto from "node:crypto";
import type { TenantTx } from "../with-tenant.js";
import { hashBearerToken } from "../crypto/token-hash.js";

export interface InvitationRow {
  id: string;
  organizationId: string;
  email: string;
  role: string;
  /** The raw token for the invitation link. Only its hash is stored. */
  token: string;
  expiresAt: Date;
  /** TIM-008: access end date for the membership (auditors only). */
  accessExpiresAt: Date | null;
  /** ORG-007: primary department of the employee created on accept. */
  departmentId: string | null;
  invitedById: string | null;
  acceptedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateInvitationData {
  email: string;
  role?: string | undefined;
  invitedById?: string | null | undefined;
  expiresInDays?: number | undefined;
  accessExpiresAt?: Date | null | undefined;
  departmentId?: string | null | undefined;
}

export interface AcceptedInvitation {
  accessExpiresAt: Date | null;
  /** Null for auditors, or when the department was deleted since. */
  departmentId: string | null;
  createdAt: Date;
}

/** AUTH-005: an invitation link lives 7 days, from creation or from a resend. */
export const INVITATION_TTL_DAYS = 7;

/** The invitation a resend targets, locked until the transaction ends. */
export interface ResendTarget {
  id: string;
  email: string;
  role: string;
  /**
   * Unaccepted, unexpired, and inside its auditor access window (TIM-008):
   * the same test markAccepted applies. A cancelled invitation has an expiry
   * of now, so it is not pending and cannot be resent.
   */
  pending: boolean;
}

export class InvitationRepository {
  async create(
    tx: TenantTx,
    data: CreateInvitationData,
  ): Promise<InvitationRow> {
    const token = crypto.randomBytes(32).toString("hex");
    const days = data.expiresInDays ?? INVITATION_TTL_DAYS; // AUTH-005
    const expiresAt = new Date(Date.now() + days * 24 * 60 * 60 * 1000);

    const rows = await tx<Omit<InvitationRow, "token">[]>`
      INSERT INTO invitations (
        email, role, token, expires_at, invited_by_id, access_expires_at,
        department_id
      ) VALUES (
        ${data.email.toLowerCase().trim()},
        ${data.role ?? "employee"},
        ${hashBearerToken(token)},
        ${expiresAt},
        ${data.invitedById ?? null},
        ${data.accessExpiresAt ?? null},
        ${data.departmentId ?? null}
      )
      RETURNING id, organization_id as "organizationId", email, role,
                expires_at as "expiresAt", access_expires_at as "accessExpiresAt",
                department_id as "departmentId", invited_by_id as "invitedById", accepted_at as "acceptedAt",
                created_at as "createdAt", updated_at as "updatedAt"
    `;

    // The raw token exists only here, for the email; the row keeps the hash.
    return { ...rows[0]!, token };
  }

  /**
   * Locks one invitation of the tenant for a resend (AUTH-005). Null when it
   * does not exist in this organization.
   */
  async lockForResend(tx: TenantTx, id: string): Promise<ResendTarget | null> {
    const rows = await tx<ResendTarget[]>`
      SELECT id, email, role,
             (accepted_at IS NULL AND expires_at > now()
              AND (access_expires_at IS NULL OR access_expires_at > now())
             ) AS pending
      FROM invitations
      WHERE id = ${id}
        AND organization_id = ${tx.__tenantContext.organizationId}
      FOR UPDATE
    `;
    return rows[0] ?? null;
  }

  /**
   * Replaces the link of a pending invitation (AUTH-005): the previous token
   * stops matching at once and the expiry restarts from now. Only the hash is
   * stored; the raw token is returned for the email.
   */
  async rotateToken(
    tx: TenantTx,
    id: string,
  ): Promise<{ token: string; expiresAt: Date }> {
    const token = crypto.randomBytes(32).toString("hex");
    const expiresAt = new Date(
      Date.now() + INVITATION_TTL_DAYS * 24 * 60 * 60 * 1000,
    );
    await tx`
      UPDATE invitations
      SET token = ${hashBearerToken(token)}, expires_at = ${expiresAt},
          updated_at = now()
      WHERE id = ${id}
        AND organization_id = ${tx.__tenantContext.organizationId}
    `;
    return { token, expiresAt };
  }

  // Token lookups happen before a tenant context exists: see
  // IdentityRepository.invitation.

  /**
   * Marks the invitation used and returns its access end date, or null when
   * it was already used or its access end date (TIM-008) has passed: an
   * auditor invitation whose access window is over cannot be accepted.
   */
  async markAccepted(
    tx: TenantTx,
    id: string,
  ): Promise<AcceptedInvitation | null> {
    const rows = await tx<AcceptedInvitation[]>`
      UPDATE invitations
      SET accepted_at = now(), updated_at = now()
      WHERE id = ${id}
        AND accepted_at IS NULL
        AND (access_expires_at IS NULL OR access_expires_at > now())
      RETURNING access_expires_at AS "accessExpiresAt",
                department_id AS "departmentId", created_at AS "createdAt"
    `;
    return rows[0] ?? null;
  }

  /** TIM-008: the auditor access end date an invitation grants, if any. */
  async accessExpiresAt(tx: TenantTx, id: string): Promise<Date | null> {
    const rows = await tx<{ accessExpiresAt: Date | null }[]>`
      SELECT access_expires_at AS "accessExpiresAt"
      FROM invitations
      WHERE id = ${id}
        AND organization_id = ${tx.__tenantContext.organizationId}
    `;
    return rows[0]?.accessExpiresAt ?? null;
  }
}
