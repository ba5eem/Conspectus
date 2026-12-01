-- PDF research reports (ADR 0014): rendered by this event's worker, stored in this event's DB
-- (event-owned storage, removed with the event), newest few kept.
CREATE TABLE reports (
  id           bigserial PRIMARY KEY,
  status       text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'running', 'done', 'failed')),
  params       jsonb NOT NULL,
  requested_by text NOT NULL,
  requested_at timestamptz NOT NULL DEFAULT now(),
  started_at   timestamptz,
  finished_at  timestamptz,
  pdf          bytea,
  bytes        int,
  pages        int,
  error        text
);
CREATE INDEX reports_pending_idx ON reports (id) WHERE status = 'pending';
