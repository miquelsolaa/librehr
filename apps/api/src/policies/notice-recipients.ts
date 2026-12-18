import {
  EmployeeRepository,
  NoticeCandidateRepository,
  UserRepository,
  type TenantTx,
} from "@librehr/db";
import type { PolicyUserContext } from "./can.js";
import { canDecideCorrection } from "./approvals.js";
import type { ScopedEmployee } from "./context.js";

const employeeRepo = new EmployeeRepository();
const userRepo = new UserRepository();
const candidateRepo = new NoticeCandidateRepository();

/** A notice recipient: user id and login email (null if none). */
export interface NoticeRecipient {
  userId: string;
  email: string | null;
}

/**
 * NOT-001 (a): the users who should hear about a new time correction, i.e.
 * everyone `/v1/approvals/pending` would list it to. The rule is
 * `canDecideCorrection`, applied to each active member with the context that
 * member would hold: the manager gets their direct-report context, others get
 * their role context. The requester never appears. Members and emails come
 * from one query, so the cost does not grow with the organization.
 *
 * @example
 * await correctionNoticeRecipients(tx, employee);
 */
export async function correctionNoticeRecipients(
  tx: TenantTx,
  target: ScopedEmployee,
): Promise<NoticeRecipient[]> {
  const orgId = target.organizationId;
  const manager = target.managerId
    ? (await employeeRepo.findScopeByIds(tx, [target.managerId]))[0]
    : undefined;
  const managerUserId = manager?.userId ?? null;

  const members = await candidateRepo.listActiveMembers(tx);
  const recipients: NoticeRecipient[] = [];
  for (const member of members) {
    const isManager = managerUserId !== null && member.userId === managerUserId;
    const ctx: PolicyUserContext = {
      userId: member.userId,
      organizationId: orgId,
      role: member.role,
      ...(isManager && manager ? { employeeId: manager.id } : {}),
      ...(isManager ? { reports: [target.id] } : {}),
    };
    if (canDecideCorrection(ctx, target)) {
      recipients.push({ userId: member.userId, email: member.email });
    }
  }
  return recipients;
}

/** Email address of a user, or null when the account is gone. */
export async function emailOfUser(
  tx: TenantTx,
  userId: string,
): Promise<string | null> {
  return (await userRepo.findById(tx, userId))?.email ?? null;
}

/** The user account of an employee, or null when they have none. */
export async function userIdOfEmployee(
  tx: TenantTx,
  employeeId: string,
): Promise<string | null> {
  return (await employeeRepo.findById(tx, employeeId))?.userId ?? null;
}
