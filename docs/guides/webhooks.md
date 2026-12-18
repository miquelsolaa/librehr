# Outbound webhooks (ADM-006)

An organization admin registers HTTPS endpoints under **Settings → Webhooks** and picks the
events each one receives. LibreHR then sends a signed `POST` to the endpoint every time one of
those events happens. **Send test ping** sends a `test.ping` request with the same format and
signature, so you can check your receiver before real events arrive.

## Events and payloads

Every request body is JSON:

```json
{
  "id": "6f0c2a4e-8a51-4a43-9d1e-0d8f7a3b2c10",
  "event": "employee.terminated",
  "timestamp": "2026-12-18T10:04:31.120Z",
  "organizationId": "3c9b6a54-0b2f-4f0e-9b65-0f6a8c1d2e3f",
  "data": { "employeeId": "a1d2…", "terminationDate": "2027-01-31" }
}
```

- `id` is the delivery id, also sent as the `X-LibreHR-Delivery` header. It is unique per event
  and endpoint and stays the same on every retry: use it to ignore duplicates.
- `timestamp` is when the event happened (the transaction that caused it). It does not change on
  retries.
- `data` carries identifiers and a few coarse facts only:

| Event                 | Sent when                                                                                                                    | `data`                                                                                                                                 |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `employee.created`    | An employee record is created: by HR, by a CSV import (one per row), or when an invitation that creates a record is accepted | `employeeId`                                                                                                                           |
| `employee.updated`    | An employee record is edited by HR, or by the employee through self-service                                                  | `employeeId`                                                                                                                           |
| `employee.terminated` | HR terminates an employee                                                                                                    | `employeeId`, `terminationDate` (last day, `YYYY-MM-DD`; may be in the future)                                                         |
| `leave.requested`     | A leave request is submitted                                                                                                 | `leaveRequestId`, `employeeId`                                                                                                         |
| `leave.approved`      | A leave request is approved                                                                                                  | `leaveRequestId`, `employeeId`                                                                                                         |
| `leave.rejected`      | A leave request is rejected                                                                                                  | `leaveRequestId`, `employeeId`                                                                                                         |
| `time.clocked`        | A time event is recorded: web punch, kiosk punch, or an approved correction                                                  | `timeEventId`, `employeeId`, `eventType`, `occurredAt` (ISO instant), `source` (`web`, `kiosk`, `manual`), `correctsEventId` (or null) |
| `document.uploaded`   | A document is uploaded, stored from a template, uploaded as a bulk payslip, or gets a new version                            | `documentId`, `employeeId` (null for company, department or location documents), `version`                                             |

Payloads never contain names, email addresses or other contact data, national ids, bank details,
leave types, absence or termination reasons, notes or comments, document titles, filenames or
categories. A receiver that needs more reads it through the [REST API](api-tokens.md) with a
token whose scopes allow it, so the usual permission checks and audit apply.

Disabled and deleted webhooks receive nothing. Each event is queued in the same database
transaction as the change, for every webhook that is enabled and subscribed at that moment: a
change that is rolled back sends nothing, and a committed change is delivered even if the API
stops right after. A delivery still pending when its webhook is disabled, deleted or
unsubscribed from the event is dropped, and re-enabling the webhook does not send it later.

## Verifying the signature

Each request carries:

| Header                    | Value                                                        |
| ------------------------- | ------------------------------------------------------------ |
| `X-LibreHR-Signature-256` | `t=<timestamp>,v1=<hex HMAC-SHA256>`                         |
| `X-LibreHR-Timestamp`     | Signing time, seconds since the Unix epoch (new on each try) |
| `X-LibreHR-Event`         | The event name                                               |
| `X-LibreHR-Delivery`      | The delivery id                                              |
| `User-Agent`              | `LibreHR-Webhook-Engine/1.0`                                 |

The signature is the HMAC-SHA256, keyed with the webhook's signing secret (shown once when the
webhook is created or the secret is rotated), of the string `<timestamp>.<raw request body>`.
To verify a request:

1. Read the raw body bytes before any JSON parsing.
2. Split the header on `,` and take `t` and `v1`.
3. Reject the request if `t` is more than 5 minutes away from your clock (replay protection).
4. Compute `HMAC-SHA256(secret, t + "." + body)` as lowercase hex and compare it with `v1` in
   constant time.

```js
import crypto from "node:crypto";

function verify(rawBody, header, secret, toleranceSeconds = 300) {
  const parts = Object.fromEntries(header.split(",").map((p) => p.split("=")));
  const t = Number(parts.t);
  if (!t || Math.abs(Date.now() / 1000 - t) > toleranceSeconds) return false;
  const expected = crypto
    .createHmac("sha256", secret)
    .update(`${t}.${rawBody}`)
    .digest("hex");
  const given = Buffer.from(parts.v1 ?? "", "hex");
  return (
    given.length === 32 &&
    crypto.timingSafeEqual(given, Buffer.from(expected, "hex"))
  );
}
```

## Delivery, retries and failures

The worker checks for due deliveries every minute and sends them from the worker container.

- **Success** is any `2xx` answer within 5 seconds. The response body is ignored.
- **Failures** are any other status, a redirect (never followed), a timeout, a connection or TLS
  error, or a target that the outbound guard refuses (see below). A failed try is retried after
  1, 2, 4, 8, 16, 32 and 64 minutes: 8 tries in total over about two hours. After the eighth
  failure the delivery is marked failed and not sent again.
- **At least once.** If the worker stops after your endpoint answered but before the result was
  recorded, the delivery is sent again with the same `id`. Deduplicate on it.
- **Ordering** is not guaranteed, especially across retries. Use `timestamp` and, if needed, read
  the current state through the API.
- **Last delivery** on the webhook card shows the HTTP status of the most recent try, real or
  test ping (`0` when no HTTP answer was received).

Each failed try is logged by the worker as a JSON warning (`webhook delivery failed; will retry`
or `webhook delivery failed permanently`) with the delivery id, webhook id, organization id,
event, attempt number, status code and a reason (`http_status`, `redirect`, `unreachable`,
`target_not_allowed` or `secret_unreadable`). The URL, payload and response are never logged.

## Outbound guard

Deliveries use the same guard as the test ping: the URL must be public `https://`, the host is
resolved once and every address it resolves to must be publicly routable (no loopback, private,
link-local, cloud metadata or unique-local ranges), the connection is pinned to those checked
addresses, TLS certificates are always verified, and redirects are never followed.
`HTTP_PROXY`/`HTTPS_PROXY` are not used. See
[self-hosting: outbound webhooks and proxies](self-hosting.md#outbound-webhooks-and-proxies).

## Operator settings

| Setting                                                            | Where       | Purpose                                                                                                                                                                                            |
| ------------------------------------------------------------------ | ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ENVELOPE_MASTER_KEY`, `ENVELOPE_KEY_ID`, `ENVELOPE_PREVIOUS_KEYS` | api, worker | The worker opens each webhook's encrypted signing secret with the same keys as the API. In production, without them the worker logs a warning at start and every try fails as `secret_unreadable`. |
| `WEBHOOK_DELIVERY_RETENTION_DAYS`                                  | worker      | Finished deliveries (delivered, failed, dropped) are kept this many days as a delivery log, then removed. Default 7, range 1-90.                                                                   |
| `WEBHOOKS_ALLOW_PRIVATE`                                           | api, worker | Development only, refused in production: allows `http://` and private addresses.                                                                                                                   |

Pending and logged deliveries live in the `webhook_delivery_outbox` table (migration 0079), with
row-level security per organization. They hold the event payload described above and no other
personal data; they may remain in database backups under your backup retention.
