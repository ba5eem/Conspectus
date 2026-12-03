-- S25 capacity management (ADR 0031): waiting list for windows that are currently full.
CREATE TABLE waitlist (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id           uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  starts_at         timestamptz NOT NULL,
  ends_at           timestamptz NOT NULL,
  preflight_seconds int NOT NULL DEFAULT 86400,
  note              text NOT NULL DEFAULT '' CHECK (length(note) <= 300),
  status            text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'offered', 'fulfilled', 'expired', 'cancelled')),
  offered_at        timestamptz,
  offer_expires_at  timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_at > starts_at)
);
CREATE INDEX waitlist_active_idx ON waitlist (status, created_at) WHERE status IN ('waiting', 'offered');
