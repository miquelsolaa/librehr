// Facade over the parts in ./leave/: keeps the single `LeaveRepository` API and
// the public type exports while each concept lives in its own small file.
import { LeaveBlackoutsRepository } from "./leave/blackouts.repository.js";
import { LeaveDelegationsRepository } from "./leave/delegations.repository.js";
import { LeaveLedgerRepository } from "./leave/ledger.repository.js";
import { LeaveRequestsRepository } from "./leave/requests.repository.js";
import { LeaveTypesRepository } from "./leave/types-policies.repository.js";

export type {
  CancelLeaveRequestResult,
  LeaveDeciderCandidate,
  LeaveLedgerRow,
  LeavePolicyRow,
  LeaveRequestRow,
  LeaveTypeRow,
  TeamAbsenceRow,
} from "./leave/types.js";

export class LeaveRepository {
  private readonly typesPart = new LeaveTypesRepository();
  private readonly ledgerPart = new LeaveLedgerRepository();
  private readonly requestsPart = new LeaveRequestsRepository();
  private readonly blackoutsPart = new LeaveBlackoutsRepository();
  private readonly delegationsPart = new LeaveDelegationsRepository();

  readonly getLeaveTypes = this.typesPart.getLeaveTypes.bind(this.typesPart);
  readonly findLeaveTypeById = this.typesPart.findLeaveTypeById.bind(
    this.typesPart,
  );
  readonly listPolicyLeaveTypeIds = this.typesPart.listPolicyLeaveTypeIds.bind(
    this.typesPart,
  );
  readonly policyAllowsNegativeBalance =
    this.typesPart.policyAllowsNegativeBalance.bind(this.typesPart);
  readonly createLeaveType = this.typesPart.createLeaveType.bind(
    this.typesPart,
  );
  readonly getLeavePolicies = this.typesPart.getLeavePolicies.bind(
    this.typesPart,
  );
  readonly createLeavePolicy = this.typesPart.createLeavePolicy.bind(
    this.typesPart,
  );
  readonly lockLeavePolicy = this.typesPart.lockLeavePolicy.bind(
    this.typesPart,
  );
  readonly updateLeavePolicyFullTimeHours =
    this.typesPart.updateLeavePolicyFullTimeHours.bind(this.typesPart);
  readonly updateLeavePolicyCarryoverEnforced =
    this.typesPart.updateLeavePolicyCarryoverEnforced.bind(this.typesPart);

  readonly getLedgerEntries = this.ledgerPart.getLedgerEntries.bind(
    this.ledgerPart,
  );
  readonly appendLedgerEntry = this.ledgerPart.appendLedgerEntry.bind(
    this.ledgerPart,
  );
  readonly calculateBalance = this.ledgerPart.calculateBalance.bind(
    this.ledgerPart,
  );

  readonly getLeaveRequests = this.requestsPart.getLeaveRequests.bind(
    this.requestsPart,
  );
  readonly lockEmployeeRequests = this.requestsPart.lockEmployeeRequests.bind(
    this.requestsPart,
  );
  readonly getLeaveRequestById = this.requestsPart.getLeaveRequestById.bind(
    this.requestsPart,
  );
  readonly createLeaveRequest = this.requestsPart.createLeaveRequest.bind(
    this.requestsPart,
  );
  readonly lockForDecision = this.requestsPart.lockForDecision.bind(
    this.requestsPart,
  );
  readonly approveLeaveRequest = this.requestsPart.approveLeaveRequest.bind(
    this.requestsPart,
  );
  readonly rejectLeaveRequest = this.requestsPart.rejectLeaveRequest.bind(
    this.requestsPart,
  );
  readonly cancelLeaveRequest = this.requestsPart.cancelLeaveRequest.bind(
    this.requestsPart,
  );
  readonly getTeamAbsences = this.requestsPart.getTeamAbsences.bind(
    this.requestsPart,
  );

  readonly createBlackoutPeriod = this.blackoutsPart.createBlackoutPeriod.bind(
    this.blackoutsPart,
  );
  readonly listBlackoutPeriods = this.blackoutsPart.listBlackoutPeriods.bind(
    this.blackoutsPart,
  );
  readonly findBlackoutPeriodById =
    this.blackoutsPart.findBlackoutPeriodById.bind(this.blackoutsPart);
  readonly deleteBlackoutPeriod = this.blackoutsPart.deleteBlackoutPeriod.bind(
    this.blackoutsPart,
  );

  readonly createApprovalDelegation =
    this.delegationsPart.createApprovalDelegation.bind(this.delegationsPart);
  readonly listApprovalDelegations =
    this.delegationsPart.listApprovalDelegations.bind(this.delegationsPart);
  readonly getActiveDelegationsForDelegate =
    this.delegationsPart.getActiveDelegationsForDelegate.bind(
      this.delegationsPart,
    );
  readonly getActiveDelegationsOn =
    this.delegationsPart.getActiveDelegationsOn.bind(this.delegationsPart);
  readonly listOtherLeaveDeciderCandidates =
    this.delegationsPart.listOtherLeaveDeciderCandidates.bind(
      this.delegationsPart,
    );
}
