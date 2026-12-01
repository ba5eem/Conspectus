-- Public demo (ADR 0021): demo events are ordinary isolated events owned by a system account,
-- flagged so researcher capacity and quotas ignore them (the demo has its own small budget).
ALTER TABLE events ADD COLUMN is_demo boolean NOT NULL DEFAULT false, ADD COLUMN demo_scenario text;
CREATE INDEX events_demo_idx ON events (demo_scenario) WHERE is_demo;
