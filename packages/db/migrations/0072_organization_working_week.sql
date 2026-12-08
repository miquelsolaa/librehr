-- Organization working-week template (ORG-001).
--
-- Stores the seven-day template chosen at setup or in settings as a JSON array
-- of { weekday, hours }. It only prefills new work schedules. Time, leave and
-- accrual calculations keep reading the per-employee effective-dated schedules,
-- so this column is never an input to them. Additive and safe on a populated
-- database: existing organizations keep NULL (no template chosen yet).
ALTER TABLE organizations ADD COLUMN IF NOT EXISTS working_week jsonb;
