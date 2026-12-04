-- Free forever (owner decision 2026-12-04, ADR 0042): there are no paid tiers. The never-assignable
-- 'professional' and 'enterprise' values are removed; any such row (none expected) becomes 'free'.
UPDATE events SET tier = 'free' WHERE tier IN ('professional', 'enterprise');
ALTER TABLE events DROP CONSTRAINT IF EXISTS events_tier_check;
ALTER TABLE events ADD CONSTRAINT events_tier_check CHECK (tier IN ('free', 'demo', 'internal'));
