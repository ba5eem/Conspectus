-- S20: expected reporting interval (capacity estimates, offline status).
ALTER TABLE events ADD COLUMN expected_interval_seconds int CHECK (expected_interval_seconds BETWEEN 1 AND 86400);

-- S20: which orchestrator instance holds a lease, so a restarted instance can release the leases of
-- its own previous run immediately instead of waiting for them to expire (crash recovery).
ALTER TABLE events ADD COLUMN lease_owner text;
