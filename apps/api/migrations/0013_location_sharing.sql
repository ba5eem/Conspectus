-- Guest location sharing (I3, ADR 0041). A signed-in person with access to an event (an invited guest, usually)
-- can opt in to share their phone's position as a device on that event, and stop at any time. The owner can
-- switch it off for the event; switching it off stops every share. Readings already shared stay with the
-- event until it is deleted, like any device's.
ALTER TABLE events ADD COLUMN guest_location_sharing boolean NOT NULL DEFAULT true;

CREATE TABLE location_shares (
  event_id    uuid NOT NULL REFERENCES events (id) ON DELETE CASCADE,
  user_id     uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  device_key  text NOT NULL,             -- the device in the event database (server-held; no token is issued)
  name        text NOT NULL,
  started_at  timestamptz NOT NULL DEFAULT now(),
  stopped_at  timestamptz,               -- null while sharing
  PRIMARY KEY (event_id, user_id)
);
CREATE INDEX location_shares_user_idx ON location_shares (user_id);
