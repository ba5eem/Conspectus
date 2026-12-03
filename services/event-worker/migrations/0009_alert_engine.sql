-- Alert engine (S21, ADR 0027): rule kinds, severity, cooldown, persistence, acknowledgement,
-- resolution and historical (delayed-data) alerts. Existing threshold rules keep working unchanged.

ALTER TABLE alert_rules
  ADD COLUMN kind text NOT NULL DEFAULT 'threshold'
    CHECK (kind IN ('threshold', 'condition', 'offline', 'dwell', 'proximity')),
  ADD COLUMN severity text NOT NULL DEFAULT 'warning' CHECK (severity IN ('info', 'warning', 'critical')),
  ADD COLUMN cooldown_seconds int NOT NULL DEFAULT 0 CHECK (cooldown_seconds BETWEEN 0 AND 86400),
  ADD COLUMN persistence_seconds int NOT NULL DEFAULT 0 CHECK (persistence_seconds BETWEEN 0 AND 86400),
  -- condition rules: string/boolean/enum comparisons (no code, data only)
  ADD COLUMN value_text text CHECK (length(value_text) <= 256),
  -- offline (seconds without a report), dwell (seconds inside the geofence)
  ADD COLUMN duration_seconds int CHECK (duration_seconds BETWEEN 1 AND 604800),
  ADD COLUMN geofence_id uuid REFERENCES geofences (id) ON DELETE CASCADE,
  -- proximity: distance and, optionally, which devices count as "other" (a group); NULL = any device
  ADD COLUMN distance_m double precision CHECK (distance_m > 0 AND distance_m <= 100000),
  ADD COLUMN other_group_id uuid REFERENCES device_groups (id) ON DELETE CASCADE,
  ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE alert_rules ALTER COLUMN field DROP NOT NULL, ALTER COLUMN threshold DROP NOT NULL;
ALTER TABLE alert_rules DROP CONSTRAINT IF EXISTS alert_rules_op_check;
ALTER TABLE alert_rules ADD CONSTRAINT alert_rules_op_check
  CHECK (op IN ('>', '>=', '<', '<=', '=', '!=', 'contains', 'not_contains', 'is_true', 'is_false', '-'));

-- Per (rule, device) evaluation state: when the condition started holding (persistence), the open
-- alert it raised (resolution), and when it last fired (cooldown).
ALTER TABLE alert_rule_state
  ADD COLUMN pending_since timestamptz,
  ADD COLUMN open_alert_id bigint,
  ADD COLUMN last_fired_at timestamptz;

-- When a device's current inside/outside state began (dwell).
ALTER TABLE geofence_membership ADD COLUMN since timestamptz;
UPDATE geofence_membership SET since = measured_at WHERE since IS NULL;

ALTER TABLE alerts DROP CONSTRAINT IF EXISTS alerts_kind_check;
ALTER TABLE alerts ADD CONSTRAINT alerts_kind_check
  CHECK (kind IN ('geofence_enter', 'geofence_exit', 'threshold', 'condition', 'offline', 'dwell', 'proximity'));
ALTER TABLE alerts
  ADD COLUMN severity text NOT NULL DEFAULT 'warning' CHECK (severity IN ('info', 'warning', 'critical')),
  -- open → acknowledged → resolved. Geofence crossings are point events: open until acknowledged.
  ADD COLUMN status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'acknowledged', 'resolved')),
  -- Raised from delayed data (received long after it was measured): history, never a current alert.
  ADD COLUMN historical boolean NOT NULL DEFAULT false,
  ADD COLUMN acknowledged_at timestamptz,
  ADD COLUMN acknowledged_by text,
  ADD COLUMN resolved_at timestamptz,
  ADD COLUMN resolution text CHECK (resolution IN ('condition_cleared', 'manual', 'rule_removed', 'historical')),
  ADD COLUMN received_at timestamptz,
  ADD COLUMN other_device_id uuid REFERENCES devices (id);
CREATE INDEX alerts_status_idx ON alerts (status) WHERE status <> 'resolved';

-- Expected reporting interval per device (overrides the event's; offline status and rules).
ALTER TABLE devices ADD COLUMN expected_interval_seconds int CHECK (expected_interval_seconds BETWEEN 1 AND 86400);

-- Proximity: geography index so ST_DWithin on metres uses an index instead of comparing every device.
CREATE INDEX device_state_geog_idx ON device_state USING gist ((geom::geography));
