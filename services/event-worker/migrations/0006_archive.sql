-- Event archive (ADR 0015).
-- 1) Original payload text as received (JSON.stringify of the parsed message: keeps key order and
--    every field; jsonb alone reorders keys and drops duplicate keys). Older rows fall back to jsonb.
ALTER TABLE telemetry_raw ADD COLUMN payload_text text;

-- 2) Archive jobs. The zip is stored here in 1 MiB chunks (event-owned storage; gone with the event),
--    streamed to the researcher by the API, and expired after 24 h.
CREATE TABLE archives (
  id           bigserial PRIMARY KEY,
  status       text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'running', 'done', 'failed', 'expired')),
  params       jsonb NOT NULL,
  requested_by text NOT NULL,
  requested_at timestamptz NOT NULL DEFAULT now(),
  started_at   timestamptz,
  finished_at  timestamptz,
  expires_at   timestamptz,
  progress     text,
  bytes        bigint,
  sha256       text,
  files        jsonb,
  error        text
);
CREATE INDEX archives_pending_idx ON archives (id) WHERE status = 'pending';
CREATE TABLE archive_chunks (
  archive_id bigint NOT NULL REFERENCES archives (id) ON DELETE CASCADE,
  seq        int NOT NULL,
  data       bytea NOT NULL,
  PRIMARY KEY (archive_id, seq)
);
