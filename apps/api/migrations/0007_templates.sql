-- Event templates (ADR 0023). User templates belong to their owner; built-in starters live in code.
CREATE TABLE event_templates (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  name        text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  description text NOT NULL DEFAULT '',
  blueprint   jsonb NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX event_templates_owner_idx ON event_templates (owner_id, created_at DESC);
-- A new event remembers its template; the blueprint is applied once its database exists.
ALTER TABLE events ADD COLUMN template_blueprint jsonb, ADD COLUMN template_name text, ADD COLUMN template_applied_at timestamptz;
