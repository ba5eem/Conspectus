-- Map features (S24, ADR 0030): markers, waypoint routes and imported overlays (KML/GeoJSON).
-- Display only (they never trigger alerts); geofences stay in their own table.
CREATE TABLE map_features (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind       text NOT NULL CHECK (kind IN ('marker', 'waypoints', 'overlay')),
  name       text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  geom       geometry(Geometry, 4326) NOT NULL,
  style      jsonb NOT NULL DEFAULT '{}'::jsonb,
  source     text CHECK (length(source) <= 120),
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX map_features_geom_idx ON map_features USING gist (geom);

-- Per-device map symbol (S24): icon shape and colour.
ALTER TABLE devices
  ADD COLUMN icon text CHECK (icon IN ('circle', 'triangle', 'square', 'diamond', 'star')),
  ADD COLUMN color text CHECK (color ~ '^#[0-9a-fA-F]{6}$');
CREATE TRIGGER cx_changed_map_features AFTER INSERT OR UPDATE OR DELETE ON map_features FOR EACH STATEMENT EXECUTE FUNCTION cx_notify_changed();
