-- Per-event research database. Destroyed in full with the event.
CREATE EXTENSION IF NOT EXISTS postgis;

CREATE TABLE schema_versions (
  version    serial PRIMARY KEY,
  definition jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE devices (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  device_key   text NOT NULL UNIQUE,
  name         text NOT NULL DEFAULT '',
  description  text NOT NULL DEFAULT '',
  token_hash   text NOT NULL UNIQUE,
  token_prefix text NOT NULL,
  manual_lat   double precision,
  manual_lon   double precision,
  revoked_at   timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now()
);

-- Original accepted payloads. Unique (device, message_id) gives idempotent ingestion.
CREATE TABLE telemetry_raw (
  id             bigserial PRIMARY KEY,
  device_id      uuid NOT NULL REFERENCES devices (id),
  message_id     text NOT NULL,
  measured_at    timestamptz NOT NULL,
  received_at    timestamptz NOT NULL DEFAULT now(),
  schema_version int,
  is_test        boolean NOT NULL DEFAULT false,
  payload        jsonb NOT NULL,
  processed_at   timestamptz,
  UNIQUE (device_id, message_id)
);
CREATE INDEX telemetry_raw_unprocessed_idx ON telemetry_raw (id) WHERE processed_at IS NULL;
CREATE INDEX telemetry_raw_device_time_idx ON telemetry_raw (device_id, measured_at DESC);

-- Bounded store of rejected payloads for diagnostics.
CREATE TABLE telemetry_rejected (
  id          bigserial PRIMARY KEY,
  device_id   uuid,
  received_at timestamptz NOT NULL DEFAULT now(),
  errors      jsonb NOT NULL,
  payload     jsonb
);

CREATE TABLE device_state (
  device_id     uuid PRIMARY KEY REFERENCES devices (id),
  measured_at   timestamptz NOT NULL,
  received_at   timestamptz NOT NULL,
  geom          geometry(Point, 4326),
  values        jsonb NOT NULL DEFAULT '{}'::jsonb,
  message_count bigint NOT NULL DEFAULT 0,
  late_count    bigint NOT NULL DEFAULT 0
);

CREATE TABLE geofences (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name       text NOT NULL,
  geom       geometry(Polygon, 4326) NOT NULL,
  active     boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX geofences_geom_idx ON geofences USING gist (geom);

CREATE TABLE geofence_membership (
  geofence_id uuid NOT NULL REFERENCES geofences (id) ON DELETE CASCADE,
  device_id   uuid NOT NULL REFERENCES devices (id),
  inside      boolean NOT NULL,
  measured_at timestamptz NOT NULL,
  PRIMARY KEY (geofence_id, device_id)
);

CREATE TABLE alert_rules (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name       text NOT NULL,
  field      text NOT NULL,
  op         text NOT NULL CHECK (op IN ('>', '>=', '<', '<=')),
  threshold  double precision NOT NULL,
  active     boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE alert_rule_state (
  rule_id     uuid NOT NULL REFERENCES alert_rules (id) ON DELETE CASCADE,
  device_id   uuid NOT NULL REFERENCES devices (id),
  firing      boolean NOT NULL,
  measured_at timestamptz NOT NULL,
  PRIMARY KEY (rule_id, device_id)
);

CREATE TABLE alerts (
  id          bigserial PRIMARY KEY,
  kind        text NOT NULL CHECK (kind IN ('geofence_enter', 'geofence_exit', 'threshold')),
  device_id   uuid NOT NULL REFERENCES devices (id),
  geofence_id uuid REFERENCES geofences (id) ON DELETE SET NULL,
  rule_id     uuid REFERENCES alert_rules (id) ON DELETE SET NULL,
  measured_at timestamptz NOT NULL,
  value       double precision,
  message     text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
