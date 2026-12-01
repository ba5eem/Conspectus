-- Device groups (ADR 0022): named, coloured sets of devices; a device may be in several groups.
CREATE TABLE device_groups (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name        text NOT NULL UNIQUE CHECK (length(name) BETWEEN 1 AND 60),
  color       text NOT NULL DEFAULT '#2a78d6' CHECK (color ~ '^#[0-9a-fA-F]{6}$'),
  description text NOT NULL DEFAULT '',
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE device_group_members (
  group_id  uuid NOT NULL REFERENCES device_groups (id) ON DELETE CASCADE,
  device_id uuid NOT NULL REFERENCES devices (id) ON DELETE CASCADE,
  PRIMARY KEY (group_id, device_id)
);
CREATE INDEX device_group_members_device_idx ON device_group_members (device_id);

-- Alert rules can target one device, one group, or (both NULL) all devices.
ALTER TABLE alert_rules
  ADD COLUMN target_device_id uuid REFERENCES devices (id) ON DELETE CASCADE,
  ADD COLUMN target_group_id  uuid REFERENCES device_groups (id) ON DELETE CASCADE,
  ADD CONSTRAINT alert_rules_one_target CHECK (target_device_id IS NULL OR target_group_id IS NULL);

-- Group changes affect the live map; announce them like other changes (ADR 0010).
CREATE TRIGGER cx_changed_groups AFTER INSERT OR UPDATE OR DELETE ON device_groups FOR EACH STATEMENT EXECUTE FUNCTION cx_notify_changed();
CREATE TRIGGER cx_changed_group_members AFTER INSERT OR UPDATE OR DELETE ON device_group_members FOR EACH STATEMENT EXECUTE FUNCTION cx_notify_changed();
