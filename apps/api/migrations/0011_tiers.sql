-- Product tiers (S27 follow-up, ADR 0034). Existing events are free-beta events; demo events use the demo tier.
ALTER TABLE events ADD COLUMN tier text NOT NULL DEFAULT 'free'
  CHECK (tier IN ('free', 'demo', 'professional', 'enterprise', 'internal'));
UPDATE events SET tier = 'demo' WHERE is_demo;
