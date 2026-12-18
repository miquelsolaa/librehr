"use client";

import * as React from "react";
import type { MeResponse } from "@librehr/contracts";
import { getStoredSession } from "@/lib/auth";
import { useApiQuery } from "@/lib/use-api-query";
import type { ApiQueryError } from "@/lib/problem";
import { TWO_FACTOR_ENROLMENT_EVENT } from "@/lib/two-factor-enrolment";
import { AUTH_STORAGE_KEY } from "../../public/offline-clock/storage.js";

export interface MeValue {
  /** The signed-in account as the API reports it (`GET /v1/me`). */
  data: MeResponse | undefined;
  loading: boolean;
  error: ApiQueryError | null;
  /** Asks the API again, e.g. after the profile or the email changed. */
  refresh: () => void;
}

const MeContext = React.createContext<MeValue | null>(null);

/**
 * One `GET /v1/me` for the whole app shell. The layout, the email banner and
 * any page read the same answer through `useMe()` instead of asking again.
 *
 * It is also the one place that notices an expired or revoked session: a 401
 * here forgets the cached profile and opens sign-in (the query's default),
 * for every role including kiosk devices. Other shell queries ignore 401s so
 * only this one navigates.
 */
export function MeProvider({ children }: { children: React.ReactNode }) {
  const { data, loading, error, refetch } = useApiQuery("me", (client) =>
    client.getMe(),
  );
  // AUTH-003: any screen refused with TWO_FACTOR_ENROLMENT_REQUIRED makes
  // the shell ask again; the answer then routes the person to enrolment.
  // Once the answer already says so, further refusals change nothing.
  const enrolmentKnown = React.useRef(false);
  React.useEffect(() => {
    enrolmentKnown.current = data?.twoFactorEnrolmentRequired === true;
  }, [data]);
  React.useEffect(() => {
    const onRefused = () => {
      if (!enrolmentKnown.current) refetch();
    };
    window.addEventListener(TWO_FACTOR_ENROLMENT_EVENT, onRefused);
    return () =>
      window.removeEventListener(TWO_FACTOR_ENROLMENT_EVENT, onRefused);
  }, [refetch]);
  const value = React.useMemo<MeValue>(
    () => ({ data, loading, error, refresh: refetch }),
    [data, loading, error, refetch],
  );
  return <MeContext.Provider value={value}>{children}</MeContext.Provider>;
}

export function useMe(): MeValue {
  const value = React.useContext(MeContext);
  if (!value) throw new Error("useMe must be used inside <MeProvider>");
  return value;
}

function subscribeToSession(onChange: () => void) {
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === AUTH_STORAGE_KEY) onChange();
  };
  window.addEventListener("storage", onStorage);
  return () => window.removeEventListener("storage", onStorage);
}

/**
 * The account the shell renders for: the server's answer, and only while
 * this browser holds a signed-in profile. Identity comes from the server,
 * never from the cached profile (a stale name or role must not drive the
 * shell), but without a profile the shell shows nobody.
 */
export function useShellUser(): MeResponse["user"] | undefined {
  const { data } = useMe();
  return useHasStoredProfile() ? data?.user : undefined;
}

/** Whether this browser holds a signed-in profile; false on the server. */
export function useHasStoredProfile(): boolean {
  return React.useSyncExternalStore(
    subscribeToSession,
    () => getStoredSession() !== null,
    () => false,
  );
}
