"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { useLocale } from "next-intl";
import type { LibreHrApiClient } from "@librehr/contracts";
import { getApiClient } from "@/lib/api-client";
import { endExpiredSession } from "@/lib/auth";
import { createQueryRunner } from "@/lib/api-query";
import type { ApiQueryError } from "@/lib/problem";

export interface UseApiQueryOptions {
  /**
   * What a 401 does. `"signIn"` (default) forgets the cached profile and
   * opens the sign-in page with a return path, as ending the current session
   * does elsewhere. `"ignore"` only reports the error, for secondary shell
   * queries: the shell's `GET /v1/me` is the one place that signs out.
   */
  onUnauthorized?: "signIn" | "ignore";
}

export interface ApiQueryResult<T> {
  /** The last answer for this key; kept while a refetch is in flight. */
  data: T | undefined;
  /** Why the last request failed; null after a success. */
  error: ApiQueryError | null;
  loading: boolean;
  /** Asks again, keeping `data` visible until the new answer arrives. */
  refetch: () => void;
}

interface Settled<T> {
  /** Identifies the request this state answers: key plus refetch count. */
  token: string | null;
  key: string | null;
  data: T | undefined;
  error: ApiQueryError | null;
}

/**
 * Loads data from the API for a client component.
 *
 * - Components asking for the same `key` at the same time share one request.
 * - The request is aborted on unmount or when `key` changes, and a slow
 *   answer never replaces a newer one.
 * - Errors are typed from the API's problem+json body.
 * - A `null` key means "do not ask yet" (for example until the role is known).
 *
 * The key must identify everything the fetcher asks for; put ids and filters
 * in it. The fetcher gets a client bound to the request's AbortSignal.
 *
 * @example
 * const { data, error, loading, refetch } = useApiQuery(
 *   `employee:${id}`,
 *   (client) => client.getEmployee(id),
 * );
 */
export function useApiQuery<T>(
  key: string | null,
  fetcher: (client: LibreHrApiClient, signal: AbortSignal) => Promise<T>,
  options: UseApiQueryOptions = {},
): ApiQueryResult<T> {
  const router = useRouter();
  const locale = useLocale();
  const [attempt, setAttempt] = React.useState(0);
  const [settled, setSettled] = React.useState<Settled<T>>({
    token: null,
    key: null,
    data: undefined,
    error: null,
  });
  const token = key === null ? null : `${attempt}:${key}`;

  // The latest fetcher and options, so an inline arrow does not restart the
  // request on every render.
  const latest = React.useRef({ fetcher, options, router, locale });
  React.useEffect(() => {
    latest.current = { fetcher, options, router, locale };
  });

  React.useEffect(() => {
    if (key === null || token === null) return;
    const runner = createQueryRunner<T>((outcome, answeredKey) => {
      if (outcome.status === "success") {
        setSettled({
          token,
          key: answeredKey,
          data: outcome.data,
          error: null,
        });
        return;
      }
      setSettled((previous) => ({
        token,
        key: answeredKey,
        // A failed refresh keeps what was already shown for the same key.
        data: previous.key === answeredKey ? previous.data : undefined,
        error: outcome.error,
      }));
      const current = latest.current;
      if (
        outcome.error.kind === "problem" &&
        outcome.error.status === 401 &&
        current.options.onUnauthorized !== "ignore"
      ) {
        endExpiredSession(
          (href) => current.router.replace(href),
          current.locale,
        );
      }
    });
    runner.run(key, (signal) =>
      latest.current.fetcher(getApiClient().withSignal(signal), signal),
    );
    return () => runner.cancel();
  }, [key, token]);

  const refetch = React.useCallback(() => setAttempt((n) => n + 1), []);

  const current = settled.key === key;
  return {
    data: current ? settled.data : undefined,
    error: current && settled.token === token ? settled.error : null,
    loading: token !== null && settled.token !== token,
    refetch,
  };
}
