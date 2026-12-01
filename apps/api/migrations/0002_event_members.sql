-- Collaborator roles (ADR 0017). The event owner stays events.owner_id; collaborators are granted
-- by email (they may not have an account yet) with one of two roles. Removing a row revokes access
-- immediately; history stays in audit_log.
CREATE TABLE event_members (
  event_id   uuid NOT NULL REFERENCES events (id) ON DELETE CASCADE,
  email      text NOT NULL CHECK (email = lower(email)),
  role       text NOT NULL CHECK (role IN ('admin', 'observer')),
  invited_by text NOT NULL,
  invited_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (event_id, email)
);
CREATE INDEX event_members_email_idx ON event_members (email);
CREATE INDEX audit_log_event_idx ON audit_log (event_id, at DESC);
