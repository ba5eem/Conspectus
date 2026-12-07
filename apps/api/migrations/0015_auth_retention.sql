-- Retention for expired authentication records (#69): indexes for the bounded cleanup job (retention.ts).
CREATE INDEX IF NOT EXISTS sessions_expires_idx ON sessions (expires_at);
CREATE INDEX IF NOT EXISTS login_codes_expires_idx ON login_codes (expires_at);
