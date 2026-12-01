-- Historical playback (ADR 0012): per-message measured position, filled by the worker when it
-- processes a row (telemetry only; a device's manual location is never written here), plus
-- researcher annotations.
ALTER TABLE telemetry_raw ADD COLUMN lat double precision, ADD COLUMN lon double precision;

-- Backfill rows processed before this migration, using the mapping of the schema version each
-- row was validated against (same rule as extractSemantics: numeric JSON values only).
UPDATE telemetry_raw r SET
  lat = CASE WHEN jsonb_typeof(r.payload -> (s.definition -> 'mapping' ->> 'latitude')) = 'number'
             THEN (r.payload ->> (s.definition -> 'mapping' ->> 'latitude'))::float8 END,
  lon = CASE WHEN jsonb_typeof(r.payload -> (s.definition -> 'mapping' ->> 'longitude')) = 'number'
             THEN (r.payload ->> (s.definition -> 'mapping' ->> 'longitude'))::float8 END
FROM schema_versions s
WHERE s.version = r.schema_version AND r.processed_at IS NOT NULL
  AND s.definition -> 'mapping' ? 'latitude' AND s.definition -> 'mapping' ? 'longitude';

CREATE INDEX telemetry_raw_time_idx ON telemetry_raw (measured_at);

CREATE TABLE annotations (
  id         bigserial PRIMARY KEY,
  at         timestamptz NOT NULL,
  text       text NOT NULL CHECK (length(text) BETWEEN 1 AND 1000),
  device_id  uuid REFERENCES devices (id),
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX annotations_at_idx ON annotations (at);
