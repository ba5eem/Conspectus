-- Public alert disclosure (#57, ADR 0045): record which telemetry field a threshold/condition alert measured,
-- so the public page can decide from the alert itself, not from the rule's current field (a rule can be edited
-- to watch another field after it fired). Alerts raised before this column existed have NULL and never show values.
ALTER TABLE alerts ADD COLUMN IF NOT EXISTS field text;
