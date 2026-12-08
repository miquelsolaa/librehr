import {
  EmployeeRepository,
  OrganizationRepository,
  UserRepository,
  type TenantTx,
} from "@librehr/db";
import type { PolicyUserContext } from "../policies/can.js";
import {
  canDecideLeave,
  loadDelegatedManagerIds,
} from "../policies/approvals.js";
import type { ScopedEmployee } from "../policies/context.js";
import { emailOfUser } from "../policies/notice-recipients.js";
import type { OutboundNotice } from "./personal-notice-dispatch.js";
import { noticeLocale } from "./personal-notices.js";
import {
  leaveDecidedEmail,
  leaveRange,
  leaveRequestedEmail,
  type LeaveDecision,
} from "./leave-notices.js";

const employeeRepo = new EmployeeRepository();
const orgRepo = new OrganizationRepository();
const userRepo = new UserRepository();

/**
 * NOT-001: emails everyone who can decide a new leave request, the people
 * `/v1/approvals/pending` lists it to. The rule is `canDecideLeave`, with each
 * active member's own context and active LEA-008 delegations, so a delegate
 * hears about requests they can act on.
 *
 * Email is returned, not sent: the caller sends it after commit, and only
 * when the request was created by this call. Without an `appUrl` there are no
 * absolute links, so nothing is sent.
 */
export async function notifyLeaveApprovers(
  tx: TenantTx,
  input: {
    employee: ScopedEmployee;
    employeeName: string;
    startDate: string;
    endDate: string;
    today: string;
    appUrl: string | undefined;
  },
): Promise<OutboundNotice[]> {
  const outbound: OutboundNotice[] = [];
  if (!input.appUrl) return outbound;

  const org = await orgRepo.findById(tx, input.employee.organizationId);
  const locale = noticeLocale(org?.defaultLocale);
  const range = leaveRange(input.startDate, input.endDate);
  const manager = input.employee.managerId
    ? (await employeeRepo.findScopeByIds(tx, [input.employee.managerId]))[0]
    : undefined;

  for (const member of await userRepo.listActiveMemberRoles(tx)) {
    const memberEmp = await employeeRepo.findByUserId(tx, member.userId);
    const isManager =
      memberEmp !== null &&
      manager !== undefined &&
      memberEmp.id === manager.id;
    const ctx: PolicyUserContext = {
      userId: member.userId,
      organizationId: input.employee.organizationId,
      role: member.role,
      ...(memberEmp ? { employeeId: memberEmp.id } : {}),
      ...(isManager ? { reports: [input.employee.id] } : {}),
    };
    const delegated = memberEmp
      ? await loadDelegatedManagerIds(tx, memberEmp.id, input.today)
      : [];
    if (!canDecideLeave(ctx, input.employee, delegated)) continue;

    const to = await emailOfUser(tx, member.userId);
    if (!to) continue;
    outbound.push({
      ...leaveRequestedEmail(input.appUrl, locale, input.employeeName, range),
      to,
    });
  }
  return outbound;
}

/**
 * NOT-001: tells the requester their leave was approved or rejected. The
 * decision comment is never part of the email. Notification rows are written
 * separately by the decide route, as before.
 */
export async function notifyLeaveDecision(
  tx: TenantTx,
  input: {
    employee: ScopedEmployee;
    decision: LeaveDecision;
    startDate: string;
    endDate: string;
    appUrl: string | undefined;
  },
): Promise<OutboundNotice[]> {
  if (!input.appUrl || !input.employee.userId) return [];
  const to = await emailOfUser(tx, input.employee.userId);
  if (!to) return [];
  const org = await orgRepo.findById(tx, input.employee.organizationId);
  const locale = noticeLocale(org?.defaultLocale);
  const range = leaveRange(input.startDate, input.endDate);
  return [
    {
      ...leaveDecidedEmail(input.appUrl, locale, input.decision, range),
      to,
    },
  ];
}
