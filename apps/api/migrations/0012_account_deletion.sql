-- Account deletion (I1, ADR 0040; App Store guideline 5.1.1(v)). Accounts with no event history are deleted
-- outright. Accounts whose past events or deletion receipts still refer to them are anonymized instead: the
-- email is replaced, sessions, codes, memberships and templates are removed, and deleted_at is set.
ALTER TABLE users ADD COLUMN deleted_at timestamptz;
