import { isAbortError, toApiQueryError, type ApiQueryError } from "./problem";

/**
 * Framework-free core of `useApiQuery`: one request per key while it is in
 * flight, cancelled when nobody waits for it any more, and a guard so a slow
 * answer can never replace a newer one.
 */

export type QueryFetcher<T> = (signal: AbortSignal) => Promise<T>;

interface Entry {
  promise: Promise<unknown>;
  controller: AbortController;
  waiting: number;
  settled: boolean;
}

const inFlight = new Map<string, Entry>();

export interface SharedRequest<T> {
  promise: Promise<T>;
  /** Stop waiting. The request is aborted once nobody waits for it. */
  release: () => void;
}

/**
 * Starts `fetcher`, or joins the request already in flight for `key`. Callers
 * sharing a key must ask for the same thing: the first fetcher wins.
 */
export function shareRequest<T>(
  key: string,
  fetcher: QueryFetcher<T>,
): SharedRequest<T> {
  let entry = inFlight.get(key);
  if (!entry) {
    const controller = new AbortController();
    const created: Entry = {
      controller,
      waiting: 0,
      settled: false,
      promise: Promise.resolve()
        .then(() => fetcher(controller.signal))
        .finally(() => {
          created.settled = true;
          if (inFlight.get(key) === created) inFlight.delete(key);
        }),
    };
    // An aborted request rejects with nobody listening; that is expected.
    created.promise.catch(() => undefined);
    inFlight.set(key, created);
    entry = created;
  }
  const joined = entry;
  joined.waiting++;
  let released = false;
  return {
    promise: joined.promise as Promise<T>,
    release: () => {
      if (released) return;
      released = true;
      joined.waiting--;
      if (joined.waiting === 0 && !joined.settled) {
        joined.controller.abort();
        if (inFlight.get(key) === joined) inFlight.delete(key);
      }
    },
  };
}

export type QueryOutcome<T> =
  { status: "success"; data: T } | { status: "error"; error: ApiQueryError };

export interface QueryRunner<T> {
  /** Starts a request; the outcome of any earlier one is dropped. */
  run: (key: string, fetcher: QueryFetcher<T>) => void;
  /** Drops the current request (unmount, or the key went away). */
  cancel: () => void;
}

/**
 * Runs one query at a time for a single consumer. `onOutcome` is called only
 * for the latest `run`, and never for a cancelled or aborted request.
 */
export function createQueryRunner<T>(
  onOutcome: (outcome: QueryOutcome<T>, key: string) => void,
): QueryRunner<T> {
  let latest = 0;
  let release: (() => void) | null = null;
  return {
    run: (key, fetcher) => {
      const id = ++latest;
      const previous = release;
      const shared = shareRequest(key, fetcher);
      release = shared.release;
      // Released after joining, so a refetch of the same key that is still
      // in flight is reused instead of aborted and sent again.
      previous?.();
      shared.promise.then(
        (data) => {
          if (id === latest) onOutcome({ status: "success", data }, key);
        },
        (err: unknown) => {
          if (id !== latest || isAbortError(err)) return;
          onOutcome({ status: "error", error: toApiQueryError(err) }, key);
        },
      );
    },
    cancel: () => {
      latest++;
      release?.();
      release = null;
    },
  };
}
