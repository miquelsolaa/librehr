// Row shapes of the shift roster tables, shared by the shift repositories.
export interface ShiftTemplateRow {
  id: string;
  organizationId: string;
  name: string;
  code: string;
  type: string;
  startTime: string;
  endTime: string;
  color: string;
  breakMinutes: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface ShiftPatternRow {
  id: string;
  organizationId: string;
  name: string;
  cycleDays: number;
  description: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface ShiftPatternStepRow {
  id: string;
  organizationId: string;
  patternId: string;
  stepOrder: number;
  shiftTemplateId: string | null;
  isRest: boolean;
  shiftCode?: string;
  shiftName?: string;
}

export interface ShiftAssignmentRow {
  id: string;
  organizationId: string;
  employeeId: string;
  employeeName?: string;
  date: string;
  shiftTemplateId: string | null;
  shiftCode?: string;
  shiftName?: string;
  shiftType?: string;
  startTime?: string;
  endTime?: string;
  color?: string;
  status: string;
  notes: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface ShiftSwapRow {
  id: string;
  organizationId: string;
  requesterId: string;
  requesterName?: string;
  targetEmployeeId: string;
  targetEmployeeName?: string;
  requesterDate: string;
  targetDate: string;
  status: string;
  reason: string | null;
  approverId: string | null;
  decidedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}
