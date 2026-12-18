import {
  EmployeeRepository,
  LeaveRepository,
  NoticeCandidateRepository,
  OrganizationRepository,
  type TenantTx,
} from "@librehr/db";
import type { PolicyUserContext } from "../policies/can.js";
import { canDecideLeave, honouredDelegations } from "../policies/approvals.js";
import type { ScopedEmployee } from "../policies/context.js";
import { emailOfUser } from "../policies/notice-recipients.js";
import { queueNoticeEmails } from "./notice-outbox.js";
import type { OutboundNotice } from "./personal-notice-dispatch.js";
import { noticeLocale } from "./personal-notices.js";
import { leaveRange, type LeaveDecision } from "./leave-notices.js";

const employeeRepo = new EmployeeRepository();
const leaveRepo = new LeaveRepository();
const candidateRepo = new NoticeCandidateRepository();
const orgRepo = new OrganizationRepository();

/**
 * NOT-001: emails everyone who can decide a new leave request, the people
 * `/v1/approvals/pending` lists it to. The rule is `canDecideLeave`, with each
 * active member's own context and active LEA-008 delegations, so a delegate
 * hears about requests they can act on.
 *
 * Members, their emails and employee ids, and the day's delegations are read
 * in a fixed number of queries and the rule is applied in memory: the cost
 * does not grow with the organization (audit findings 23 and 86).
 *
 * Email is queued in the transaction, only when the request was created by
 * this call. Without an `appUrl` there are no absolute links, so nothing is
 * sent.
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
): Promise<void> {
  const appUrl = input.appUrl;
  if (!appUrl) return;

  const org = await orgRepo.findById(tx, input.employee.organizationId);
  const locale = noticeLocale(org?.defaultLocale);
  const range = leaveRange(input.startDate, input.endDate);
  const manager = input.employee.managerId
    ? (await employeeRepo.findScopeByIds(tx, [input.employee.managerId]))[0]
    : undefined;
  const members = await candidateRepo.listActiveMembers(tx);
  const delegationsByDelegate = new Map<
    string,
    { managerEmployeeId: string; managerRole: string | null }[]
  >();
  for (const d of await leaveRepo.getActiveDelegationsOn(tx, input.today)) {
    const list = delegationsByDelegate.get(d.delegateEmployeeId) ?? [];
    list.push(d);
    delegationsByDelegate.set(d.delegateEmployeeId, list);
  }

  const outbound: OutboundNotice[] = [];
  for (const member of members) {
    const isManager =
      member.employeeId !== null &&
      manager !== undefined &&
      member.employeeId === manager.id;
    const ctx: PolicyUserContext = {
      userId: member.userId,
      organizationId: input.employee.organizationId,
      role: member.role,
      ...(member.employeeId ? { employeeId: member.employeeId } : {}),
      ...(isManager ? { reports: [input.employee.id] } : {}),
    };
    const delegated = member.employeeId
      ? honouredDelegations(delegationsByDelegate.get(member.employeeId) ?? [])
      : [];
    if (!canDecideLeave(ctx, input.employee, delegated)) continue;
    if (!member.email) continue;
    outbound.push({
      template: "leave-requested",
      appUrl,
      locale,
      employeeName: input.employeeName,
      range,
      to: member.email,
    });
  }
  await queueNoticeEmails(tx, outbound);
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
): Promise<void> {
  if (!input.appUrl || !input.employee.userId) return;
  const to = await emailOfUser(tx, input.employee.userId);
  if (!to) return;
  const org = await orgRepo.findById(tx, input.employee.organizationId);
  const locale = noticeLocale(org?.defaultLocale);
  const range = leaveRange(input.startDate, input.endDate);
  await queueNoticeEmails(tx, [
    {
      template: "leave-decided",
      appUrl: input.appUrl,
      locale,
      decision: input.decision,
      range,
      to,
    },
  ]);
}
