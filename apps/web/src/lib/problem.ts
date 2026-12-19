/**
 * What a failed API call looked like to the browser.
 *
 * The API client throws the parsed problem body (RFC 9457, a plain object)
 * when the server answered, and fetch throws an Error when nothing came back.
 */
export type ApiQueryError =
  | {
      kind: "problem";
      status: number;
      code?: string;
      title?: string;
      detail?: string;
    }
  /** No answer at all: offline, DNS, CORS, or a dropped connection. */
  | { kind: "network" };

/**
 * The problem body the API answered with, or null when the request never got
 * an answer (fetch threw an Error).
 */
export function problemOf(
  err: unknown,
): { status?: unknown; code?: unknown } | null {
  if (typeof err !== "object" || err === null || err instanceof Error) {
    return null;
  }
  return err as { status?: unknown; code?: unknown };
}

/** HTTP status of a failed API call, when the server answered with one. */
export function statusOf(err: unknown): number | undefined {
  const status = problemOf(err)?.status;
  return typeof status === "number" ? status : undefined;
}

/** True when the failure is a request cancelled through an AbortSignal. */
export function isAbortError(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "name" in err &&
    err.name === "AbortError"
  );
}

/** Narrows whatever a failed call threw to a typed error for the UI. */
export function toApiQueryError(err: unknown): ApiQueryError {
  const status = statusOf(err);
  if (status === undefined) return { kind: "network" };
  const body = err as Record<string, unknown>;
  const text = (key: string) => {
    const value = body[key];
    return typeof value === "string" ? { [key]: value } : {};
  };
  return {
    kind: "problem",
    status,
    ...text("code"),
    ...text("title"),
    ...text("detail"),
  };
}
