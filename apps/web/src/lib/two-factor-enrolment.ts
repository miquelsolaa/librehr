/**
 * AUTH-003: the API answers 403 `TWO_FACTOR_ENROLMENT_REQUIRED` on every
 * route but enrolment and sign-out while the organization requires 2FA and
 * the account has none. The browser client reports that answer as a window
 * event, so the app shell can re-read `GET /v1/me` and send the person to
 * enrolment, whichever screen made the call.
 */
export const TWO_FACTOR_ENROLMENT_REQUIRED = "TWO_FACTOR_ENROLMENT_REQUIRED";
export const TWO_FACTOR_ENROLMENT_EVENT = "librehr:two-factor-enrolment";

/** Dispatches {@link TWO_FACTOR_ENROLMENT_EVENT} when `response` is that refusal. */
export function reportEnrolmentRequired(response: Response): void {
  if (response.status !== 403 || typeof window === "undefined") return;
  // A clone, so the caller still reads the body itself.
  void response
    .clone()
    .json()
    .then((body: unknown) => {
      if (
        typeof body === "object" &&
        body !== null &&
        (body as { code?: unknown }).code === TWO_FACTOR_ENROLMENT_REQUIRED
      ) {
        window.dispatchEvent(new Event(TWO_FACTOR_ENROLMENT_EVENT));
      }
    })
    .catch(() => {
      // Not JSON: not the refusal this listens for.
    });
}
