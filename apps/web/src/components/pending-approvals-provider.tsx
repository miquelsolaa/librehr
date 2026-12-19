"use client";

import * as React from "react";
import type { PendingApprovals } from "@librehr/contracts";
import { useApiQuery } from "@/lib/use-api-query";
import type { ApiQueryError } from "@/lib/problem";
import {
  APPROVALS_CHANGED_EVENT,
  type ApprovalsChangedDetail,
} from "@/lib/approvals-events";
import { useShellUser } from "./me-provider";

export interface PendingApprovalsValue {
  /** The pending decisions as last loaded; undefined until then. */
  data: PendingApprovals | undefined;
  /** How many decisions wait; follows the approvals page between loads. */
  count: number;
  loading: boolean;
  error: ApiQueryError | null;
  refresh: () => void;
}

const PendingApprovalsContext =
  React.createContext<PendingApprovalsValue | null>(null);

const countOf = (pending: PendingApprovals) =>
  pending.leaveRequests.length + pending.timeCorrections.length;

/**
 * LEA-004 / TIM-003: the pending decisions, loaded once for the shell (the
 * navigation badge) and shared with any screen that lists them. Loaded again
 * when the approvals page reports a decision; no polling.
 */
export function PendingApprovalsProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  const role = useShellUser()?.role;
  // TIM-008 / TIM-010: auditors and kiosk devices decide nothing, and nobody
  // is asked before the role is known.
  const enabled = role !== undefined && role !== "auditor" && role !== "kiosk";
  const { data, loading, error, refetch } = useApiQuery(
    enabled ? "approvals:pending" : null,
    (client) => client.listPendingApprovals(),
    // The badge is a hint; the page itself reports failures.
    { onUnauthorized: "ignore" },
  );

  // A count announced by the approvals page, valid for the answer it was
  // announced against: a newer answer replaces it.
  const [announced, setAnnounced] = React.useState<{
    count: number;
    over: PendingApprovals | undefined;
  } | null>(null);
  const dataRef = React.useRef(data);
  React.useEffect(() => {
    dataRef.current = data;
  }, [data]);

  React.useEffect(() => {
    const onChanged = (event: Event) => {
      const { count } = (event as CustomEvent<ApprovalsChangedDetail>).detail;
      if (typeof count === "number") {
        setAnnounced({ count, over: dataRef.current });
      } else {
        setAnnounced(null);
        refetch();
      }
    };
    window.addEventListener(APPROVALS_CHANGED_EVENT, onChanged);
    return () => window.removeEventListener(APPROVALS_CHANGED_EVENT, onChanged);
  }, [refetch]);

  const value = React.useMemo<PendingApprovalsValue>(() => {
    const count = !enabled
      ? 0
      : announced && announced.over === data
        ? announced.count
        : data
          ? countOf(data)
          : 0;
    return { data, count, loading, error, refresh: refetch };
  }, [enabled, announced, data, loading, error, refetch]);

  return (
    <PendingApprovalsContext.Provider value={value}>
      {children}
    </PendingApprovalsContext.Provider>
  );
}

export function usePendingApprovals(): PendingApprovalsValue {
  const value = React.useContext(PendingApprovalsContext);
  if (!value) {
    throw new Error(
      "usePendingApprovals must be used inside <PendingApprovalsProvider>",
    );
  }
  return value;
}
