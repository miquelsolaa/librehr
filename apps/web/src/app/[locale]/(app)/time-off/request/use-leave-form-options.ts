"use client";

// Leave types and blackouts for the request form. A failed leave-type load
// is reported (finding 26): an empty required select would only show the
// browser's "select an item" tooltip and never say why.
import * as React from "react";
import type { BlackoutPeriod, LeaveType } from "@librehr/contracts";
import { getStoredSession } from "@/lib/auth";
import { getApiClient } from "@/lib/api-client";

export interface LeaveFormOptions {
  leaveTypes: LeaveType[];
  blackouts: BlackoutPeriod[];
  typesFailed: boolean;
  retry: () => void;
}

export function useLeaveFormOptions(): LeaveFormOptions {
  const [leaveTypes, setLeaveTypes] = React.useState<LeaveType[]>([]);
  const [blackouts, setBlackouts] = React.useState<BlackoutPeriod[]>([]);
  const [typesFailed, setTypesFailed] = React.useState(false);
  const [attempt, setAttempt] = React.useState(0);

  React.useEffect(() => {
    if (!getStoredSession()) return;
    let active = true;
    const client = getApiClient();
    setTypesFailed(false);
    client
      .listLeaveTypes()
      .then((types: LeaveType[]) => {
        if (!active) return;
        setLeaveTypes(types);
      })
      .catch(() => {
        if (active) setTypesFailed(true);
      });
    // Blackouts only add an advisory warning; the server enforces them.
    client
      .listBlackoutPeriods()
      .then((bo: BlackoutPeriod[]) => {
        if (active) setBlackouts(bo);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [attempt]);

  const retry = React.useCallback(() => setAttempt((n) => n + 1), []);
  return { leaveTypes, blackouts, typesFailed, retry };
}
