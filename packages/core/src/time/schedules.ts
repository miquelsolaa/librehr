export interface ScheduleRule {
  dayOfWeek: number; // 1 (Monday) to 7 (Sunday)
  expectedHours: number;
  coreStartMinutes?: number | undefined; // e.g. 9:00 = 540
  coreEndMinutes?: number | undefined; // e.g. 17:00 = 1020
  breakMinutes?: number | undefined; // standard unpaid lunch break
}

export interface WorkingTimeSchedule {
  id: string;
  name: string;
  type: "fixed" | "flexible" | "shift";
  weeklyHours: number;
  minimumDailyRestHours: number; // statutory default is 12 hours (ET art. 34.3)
  rules: ScheduleRule[];
}
