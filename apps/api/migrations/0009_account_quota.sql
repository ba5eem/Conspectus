-- S20: per-account quota override set by the operator (SPEC §21 "configure event quotas").
-- NULL = the configured free-beta default (BETA_EVENTS_PER_ACCOUNT).
ALTER TABLE users ADD COLUMN event_quota int CHECK (event_quota BETWEEN 0 AND 20);
