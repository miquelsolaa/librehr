# Notice email delivery (NOT-001)

Notice emails are written to a tenant-scoped outbox in the same transaction as the event. The worker checks it every minute, sends through SMTP, and deletes delivered messages. It retries failures with exponential backoff capped at one hour. Delivery is at least once: a worker crash after SMTP accepts a message can result in a duplicate. pg-boss jobs contain no notice content.

Undelivered messages, including their recipient and body, are deleted after `NOTICE_EMAIL_TTL_HOURS` (default 72, permitted range 1–168 hours). The worker emits a warning without message contents or recipient when a message expires. Monitor these warnings and SMTP availability; expired messages are not delivered later. Outbox data may also remain in database backups under the instance backup retention policy.
