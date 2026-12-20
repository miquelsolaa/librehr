import * as React from "react";
import type {
  EmployeeListItem,
  ShiftAssignment,
  ShiftPattern,
  ShiftSwap,
  ShiftTemplate,
} from "@librehr/contracts";
import { calendarDateInZone, daysInMonth, isoDate } from "@librehr/i18n";
import { apiClient } from "@/lib/api-client";
import { loadAllEmployees } from "./load-all-employees";
import type { RosterWarningsState } from "./roster-warnings-panel";

/** What the grid needs of an employee; the directory item satisfies it. */
export type RosterEmployee = Pick<
  EmployeeListItem,
  "id" | "firstName" | "lastName"
>;

export interface CalendarDay {
  year: number;
  month: number;
  day: number;
}

const statusOf = (error: unknown) =>
  typeof error === "object" && error !== null
    ? (error as { status?: unknown }).status
    : undefined;

/**
 * TIM-004 / TIM-005: the data behind the roster page. Each resource loads on
 * its own and only what an action changed is reloaded, so the grid stays on
 * screen while a month or a decision refreshes it.
 */
export function useRosterMonth() {
  // The roster opens on the current month in the organization's time zone
  // (the browser's zone until /me answers). Month is 1-indexed.
  const [initialDate] = React.useState(() =>
    calendarDateInZone(
      new Date(),
      Intl.DateTimeFormat().resolvedOptions().timeZone,
    ),
  );
  const [period, setPeriod] = React.useState({
    year: initialDate.year,
    month: initialDate.month,
  });
  // Today in the organization's zone, once known: the dialogs' default dates.
  const [today, setToday] = React.useState<CalendarDay | null>(null);

  const [templates, setTemplates] = React.useState<ShiftTemplate[]>([]);
  const [patterns, setPatterns] = React.useState<ShiftPattern[]>([]);
  const [assignments, setAssignments] = React.useState<ShiftAssignment[]>([]);
  const [swaps, setSwaps] = React.useState<ShiftSwap[]>([]);
  const [employees, setEmployees] = React.useState<EmployeeListItem[]>([]);
  // `loaded` turns true once per resource and stays, so a refresh keeps the
  // previous content on screen.
  const [loaded, setLoaded] = React.useState({
    definitions: false,
    assignments: false,
    swaps: false,
  });
  const [refreshing, setRefreshing] = React.useState(false);
  const [loadError, setLoadError] = React.useState(false);
  const [decisionError, setDecisionError] = React.useState(false);
  const [decidedElsewhere, setDecidedElsewhere] = React.useState(false);
  // The swap whose decision is in flight: its buttons wait for the answer.
  const [decidingId, setDecidingId] = React.useState<string | null>(null);

  const startDate = isoDate(period.year, period.month, 1);
  const monthLength = daysInMonth(period.year, period.month);
  const endDate = isoDate(period.year, period.month, monthLength);

  React.useEffect(() => {
    let cancelled = false;
    apiClient
      .getMe()
      .then((me) => me.organization.timezone)
      .catch(() => undefined)
      .then((timeZone) => {
        if (cancelled) return;
        const now = timeZone
          ? calendarDateInZone(new Date(), timeZone)
          : initialDate;
        setPeriod({ year: now.year, month: now.month });
        setToday({ year: now.year, month: now.month, day: now.day });
      });
    return () => {
      cancelled = true;
    };
  }, [initialDate]);
  const periodReady = today !== null;

  // Templates, patterns and employees do not depend on the month shown.
  const loadDefinitions = React.useCallback(async () => {
    try {
      const [tmplRes, patRes, empRes] = await Promise.all([
        apiClient.listShiftTemplates(),
        apiClient.listShiftPatterns(),
        loadAllEmployees(),
      ]);
      setTemplates(tmplRes);
      setPatterns(patRes);
      setEmployees(empRes);
      setLoaded((l) => ({ ...l, definitions: true }));
    } catch {
      setLoadError(true);
    }
  }, []);

  const reloadSwaps = React.useCallback(async () => {
    try {
      setSwaps(await apiClient.listShiftSwaps());
      setLoaded((l) => ({ ...l, swaps: true }));
    } catch {
      setLoadError(true);
    }
  }, []);

  // Only the newest request may write: a slow answer for a month the user
  // has already left must not replace the month on screen.
  const assignmentsRequest = React.useRef(0);
  const reloadAssignments = React.useCallback(async () => {
    const request = ++assignmentsRequest.current;
    setRefreshing(true);
    try {
      const rows = await apiClient.listShiftAssignments({ startDate, endDate });
      if (request !== assignmentsRequest.current) return;
      setAssignments(rows);
      setLoaded((l) => ({ ...l, assignments: true }));
    } catch {
      if (request === assignmentsRequest.current) setLoadError(true);
    } finally {
      if (request === assignmentsRequest.current) setRefreshing(false);
    }
  }, [startDate, endDate]);

  React.useEffect(() => {
    if (!periodReady) return;
    void loadDefinitions();
    void reloadSwaps();
  }, [periodReady, loadDefinitions, reloadSwaps]);

  React.useEffect(() => {
    if (periodReady) void reloadAssignments();
  }, [periodReady, reloadAssignments]);

  const retryLoad = () => {
    setLoadError(false);
    void loadDefinitions();
    void reloadSwaps();
    void reloadAssignments();
  };

  const previousMonth = React.useCallback(
    () =>
      setPeriod((p) =>
        p.month === 1
          ? { year: p.year - 1, month: 12 }
          : { year: p.year, month: p.month - 1 },
      ),
    [],
  );
  const nextMonth = React.useCallback(
    () =>
      setPeriod((p) =>
        p.month === 12
          ? { year: p.year + 1, month: 1 }
          : { year: p.year, month: p.month + 1 },
      ),
    [],
  );

  const decideSwap = async (
    id: string,
    status: "approved" | "rejected",
  ): Promise<RosterWarningsState | null> => {
    if (decidingId) return null;
    setDecidingId(id);
    setDecisionError(false);
    setDecidedElsewhere(false);
    try {
      const decided = await apiClient.decideShiftSwap(id, { status });
      // The answer carries no names: keep the ones already on screen.
      setSwaps((current) =>
        current.map((s) => (s.id === id ? { ...s, ...decided } : s)),
      );
      if (status === "approved") void reloadAssignments();
      return {
        warnings: decided.warnings,
        warningCount: decided.warningCount,
      };
    } catch (e) {
      if (statusOf(e) === 409) {
        // Decided elsewhere (TIM-004: decided once).
        setSwaps((current) => current.filter((s) => s.id !== id));
        setDecidedElsewhere(true);
      } else {
        setDecisionError(true);
      }
    } finally {
      setDecidingId(null);
    }
    return null;
  };

  return {
    year: period.year,
    month: period.month,
    monthLength,
    startDate,
    today,
    templates,
    patterns,
    assignments,
    swaps,
    employees,
    loaded,
    refreshing,
    loadError,
    retryLoad,
    previousMonth,
    nextMonth,
    reloadAssignments,
    reloadSwaps,
    decideSwap,
    decidingId,
    decisionError,
    decidedElsewhere,
  };
}
