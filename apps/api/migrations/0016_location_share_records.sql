-- Location shares outlive the account that made them (#56, #60, #78, ADR 0044). The row is what marks a device
-- as a participant's phone (never shown on public pages), so account deletion pseudonymizes it (user_id NULL,
-- name replaced) instead of deleting it. One row per (event, device); at most one per (event, person).
ALTER TABLE location_shares DROP CONSTRAINT location_shares_pkey;
ALTER TABLE location_shares ALTER COLUMN user_id DROP NOT NULL;
ALTER TABLE location_shares DROP CONSTRAINT location_shares_user_id_fkey;
ALTER TABLE location_shares ADD CONSTRAINT location_shares_user_id_fkey FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE SET NULL;
ALTER TABLE location_shares ADD PRIMARY KEY (event_id, device_key);
CREATE UNIQUE INDEX location_shares_event_user_idx ON location_shares (event_id, user_id) WHERE user_id IS NOT NULL;
