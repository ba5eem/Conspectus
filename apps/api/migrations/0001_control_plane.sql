-- Control-plane schema: accounts, sessions, event lifecycle metadata, receipts, audit.
-- Research data never lives here (it lives in each event's own database).

CREATE TABLE users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email         text NOT NULL UNIQUE,
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_login_at timestamptz
);

CREATE TABLE login_codes (
  id          bigserial PRIMARY KEY,
  email       text NOT NULL,
  code_hash   text NOT NULL,
  expires_at  timestamptz NOT NULL,
  attempts    int NOT NULL DEFAULT 0,
  consumed_at timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX login_codes_email_idx ON login_codes (email, created_at DESC);

CREATE TABLE sessions (
  token_hash text PRIMARY KEY,
  user_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE events (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  short_id             text NOT NULL UNIQUE,
  owner_id             uuid NOT NULL REFERENCES users (id),
  name                 text NOT NULL,
  description          text NOT NULL DEFAULT '',
  slug                 text NOT NULL,
  timezone             text NOT NULL DEFAULT 'UTC',
  starts_at            timestamptz NOT NULL,
  ends_at              timestamptz NOT NULL,
  preflight_seconds    int NOT NULL,
  post_event_seconds   int NOT NULL,
  provision_at         timestamptz NOT NULL,
  expires_at           timestamptz NOT NULL,
  expected_devices     int NOT NULL DEFAULT 10,
  map_center_lat       double precision NOT NULL DEFAULT 0,
  map_center_lon       double precision NOT NULL DEFAULT 0,
  map_zoom             double precision NOT NULL DEFAULT 2,
  state                text NOT NULL DEFAULT 'scheduled' CHECK (state IN
                         ('draft','scheduled','provisioning','preflight','active','post_event','destroying','destroyed','failed')),
  state_changed_at     timestamptz NOT NULL DEFAULT now(),
  lease_until          timestamptz,
  attempts             int NOT NULL DEFAULT 0,
  last_error           text,
  destroy_requested_at timestamptz,
  db_password_enc      text,
  resources            jsonb NOT NULL DEFAULT '{}'::jsonb,
  provisioned_at       timestamptz,
  destroyed_at         timestamptz,
  provision_ms         int,
  teardown_ms          int,
  created_at           timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_at > starts_at)
);
-- A slug is unique among non-destroyed events; destroyed slugs may be reused.
CREATE UNIQUE INDEX events_live_slug_idx ON events (slug) WHERE state NOT IN ('destroyed');
CREATE INDEX events_state_idx ON events (state);
CREATE INDEX events_owner_idx ON events (owner_id);

CREATE TABLE deletion_receipts (
  id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id  uuid NOT NULL UNIQUE REFERENCES events (id),
  owner_id  uuid NOT NULL REFERENCES users (id),
  issued_at timestamptz NOT NULL DEFAULT now(),
  receipt   jsonb NOT NULL
);

CREATE TABLE audit_log (
  id       bigserial PRIMARY KEY,
  at       timestamptz NOT NULL DEFAULT now(),
  actor    text NOT NULL,
  action   text NOT NULL,
  event_id uuid,
  detail   jsonb NOT NULL DEFAULT '{}'::jsonb
);
