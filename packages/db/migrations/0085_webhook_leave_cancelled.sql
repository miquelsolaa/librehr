-- 0085_webhook_leave_cancelled.sql
-- ADM-006: `leave.cancelled` becomes a subscribable webhook event, queued
-- when a leave request is withdrawn (pending) or cancelled (approved). The
-- outbox CHECK of 0079 lists the events it accepts, so it is replaced with
-- one that also allows the new event. `webhooks.events` has no CHECK (the
-- API validates subscriptions with the contracts enum).
--
-- Widens a constraint only: every existing row still satisfies it, so this
-- is safe on a populated database. Revalidating the CHECK scans the outbox,
-- which only holds recent deliveries.
-- Rollback: put the 0079 list back (after deleting leave.cancelled rows).

ALTER TABLE webhook_delivery_outbox
  DROP CONSTRAINT webhook_delivery_outbox_event_check;
ALTER TABLE webhook_delivery_outbox
  ADD CONSTRAINT webhook_delivery_outbox_event_check CHECK (event IN (
    'employee.created', 'employee.updated', 'employee.terminated',
    'leave.requested', 'leave.approved', 'leave.rejected', 'leave.cancelled',
    'time.clocked', 'document.uploaded'));
