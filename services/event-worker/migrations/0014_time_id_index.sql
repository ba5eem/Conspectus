-- Export order without sorting (S27 follow-up, ADR 0035). Archives read every message ORDER BY measured_at, id;
-- on a full free-tier event (2.6 M readings) each of the four sorted reads spilled ~1 GB of temp files. With
-- (measured_at, id) the rows come in order from the index, and because readings are stored roughly in time
-- order the table is read near-sequentially. It replaces the (measured_at) index, which it also serves.
CREATE INDEX telemetry_raw_time_id_idx ON telemetry_raw (measured_at, id);
DROP INDEX IF EXISTS telemetry_raw_time_idx;
