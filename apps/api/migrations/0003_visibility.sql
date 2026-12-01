-- Event visibility and IP restrictions (ADR 0018). Private by default. A public event exposes only
-- what public_settings lists. CIDR allowlists are empty (= unrestricted) by default and are kept
-- separately for the dashboard (people) and ingestion (devices and network servers).
ALTER TABLE events
  ADD COLUMN visibility      text  NOT NULL DEFAULT 'private' CHECK (visibility IN ('private', 'public')),
  ADD COLUMN public_settings jsonb NOT NULL DEFAULT '{"fields": [], "alerts": false}'::jsonb,
  ADD COLUMN dashboard_cidrs text[] NOT NULL DEFAULT '{}',
  ADD COLUMN ingest_cidrs    text[] NOT NULL DEFAULT '{}';
CREATE INDEX events_public_slug_idx ON events (slug) WHERE visibility = 'public';
