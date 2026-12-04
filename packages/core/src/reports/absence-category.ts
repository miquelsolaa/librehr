/**
 * Coarse absence categories for reports (RPT-001, RPT-002). They never carry
 * a diagnosis or a reason, only the kind of leave (COMPLIANCE.md, special
 * category data): sickness and parental leave are reported only as such.
 */
export const ABSENCE_CATEGORIES = [
  "vacation",
  "paid_leave",
  "sick",
  "parental",
  "unpaid",
  "other",
] as const;
export type AbsenceCategory = (typeof ABSENCE_CATEGORIES)[number];

const CATEGORY_BY_CODE: Readonly<Record<string, AbsenceCategory>> = {
  vacation: "vacation",
  personal_days: "paid_leave",
  marriage: "paid_leave",
  hospitalization_family: "paid_leave",
  bereavement: "paid_leave",
  moving: "paid_leave",
  public_duty: "paid_leave",
  prenatal_exams: "paid_leave",
  family_force_majeure: "paid_leave",
  education_exams: "paid_leave",
  sick_leave: "sick",
  birth_childcare: "parental",
  parental_leave: "parental",
  parental_leave_unpaid: "parental",
  unpaid_leave: "unpaid",
};

/**
 * The report category of a leave type. Standard codes map to their category;
 * a custom code counts as `unpaid` when the type is unpaid, else `other`.
 *
 * @example
 * absenceCategory({ code: "sick_leave", isPaid: true }); // => "sick"
 * absenceCategory({ code: "training", isPaid: false }); // => "unpaid"
 */
export function absenceCategory(type: {
  code: string;
  isPaid: boolean;
}): AbsenceCategory {
  return CATEGORY_BY_CODE[type.code] ?? (type.isPaid ? "other" : "unpaid");
}

/** A record with every category at zero, in {@link ABSENCE_CATEGORIES} order. */
export function emptyCategoryTotals(): Record<AbsenceCategory, number> {
  return {
    vacation: 0,
    paid_leave: 0,
    sick: 0,
    parental: 0,
    unpaid: 0,
    other: 0,
  };
}
