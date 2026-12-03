-- Per-device arrival order (S27 follow-up, ADR 0034). The inspector and device diagnostics read each device's
-- latest arrivals; without this index Postgres scanned the primary key backwards across the whole table for any
-- device that had stopped reporting (over 5 minutes on a full free-tier event of 2.6 M readings).
CREATE INDEX telemetry_raw_device_received_idx ON telemetry_raw (device_id, received_at DESC);
