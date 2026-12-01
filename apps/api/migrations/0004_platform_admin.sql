-- Platform administration (ADR 0019).
-- Operator settings (registrations, event creation, maintenance, capacity, quotas).
CREATE TABLE platform_settings (
  key        text PRIMARY KEY,
  value      jsonb NOT NULL,
  updated_by text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
-- Suspended accounts can't sign in; their sessions are removed when suspended.
ALTER TABLE users ADD COLUMN suspended_at timestamptz, ADD COLUMN suspended_reason text;
CREATE INDEX audit_log_at_idx ON audit_log (at DESC);
