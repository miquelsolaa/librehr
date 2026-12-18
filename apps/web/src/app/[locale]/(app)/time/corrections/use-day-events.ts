"use client";

import * as React from "react";
import type { DayTimeEvent } from "@librehr/contracts";
import { getApiClient } from "@/lib/api-client";

export type DayEventsState =
  | { kind: "loading" }
  | { kind: "error" }
  | { kind: "ready"; events: readonly DayTimeEvent[] };

/**
 * The signed-in employee's effective punches on `date` (TIM-003), so a
 * correction can name the punch it replaces. A stale answer for a day the
 * person already left is ignored.
 */
export function useDayEvents(date: string): DayEventsState {
  const [state, setState] = React.useState<DayEventsState>({
    kind: "loading",
  });
  React.useEffect(() => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      setState({ kind: "ready", events: [] });
      return;
    }
    let current = true;
    setState({ kind: "loading" });
    getApiClient()
      .getDayTimeEvents(date)
      .then((res) => {
        if (!current) return;
        setState({
          kind: "ready",
          events: Array.isArray(res?.events) ? res.events : [],
        });
      })
      .catch(() => {
        if (current) setState({ kind: "error" });
      });
    return () => {
      current = false;
    };
  }, [date]);
  return state;
}
