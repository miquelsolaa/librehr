# Notice email delivery (NOT-001)

Notice emails are written to a tenant-scoped outbox in the same transaction as the event. The worker checks it every minute. For each due message it claims the row in a short transaction (a five-minute lease), commits, sends through SMTP with no database transaction open, and then deletes the delivered message or schedules the next try. It retries failures with exponential backoff (1, 2, 4 ... minutes) capped at one hour. Delivery is at least once: a worker crash after SMTP accepts a message can result in a duplicate. pg-boss jobs contain no notice content.

Undelivered messages, including their recipient and body, are deleted after `NOTICE_EMAIL_TTL_HOURS` (default 72, permitted range 1–168 hours). Expired messages are not delivered later. Outbox data may also remain in database backups under the instance backup retention policy.

## Logs

Every log line carries `requirement: "NOT-001"`, the organization id and the notice id. None carries the recipient address, a name, the message body or the SMTP server's reply text.

| Message                                           | Level | Meaning                                                                                                                                                                                                  |
| ------------------------------------------------- | ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `notice email delivery failed`                    | warn  | One try failed; it is retried. `reason` is `smtp_error` (with `errorName`, nodemailer's `errorCode` such as `EAUTH` or `ECONNECTION`, and the SMTP `responseCode` such as 535) or `smtp_not_configured`. |
| `notice email dropped: it can never be delivered` | error | Deleted without sending. `reason` is `invalid_recipient` or `invalid_payload` (a template this worker version cannot render). Retrying cannot help, so it is not retried.                                |
| `notice email expired without delivery`           | warn  | Deleted after `NOTICE_EMAIL_TTL_HOURS`; `attempts` is the number of tries made.                                                                                                                          |
| `notice email sweep finished`                     | info  | Counts per sweep: `sent`, `failed`, `dropped`, `expired`.                                                                                                                                                |

A sweep where every try fails with the same `errorCode` usually means the SMTP settings are wrong (`EAUTH`: credentials; `ECONNECTION` or `ETIMEDOUT`: host, port or firewall; `ETLS`: see `SMTP_TLS` in [self-hosting](self-hosting.md)).
