-- Research analytics (ADR 0013): runs are requested by the API and computed by this event's worker
-- (a bounded container) between telemetry batches, so analytics never compete with ingestion.
CREATE TABLE analytics_runs (
  id           bigserial PRIMARY KEY,
  status       text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'running', 'done', 'failed')),
  params       jsonb NOT NULL,
  requested_by text NOT NULL,
  requested_at timestamptz NOT NULL DEFAULT now(),
  started_at   timestamptz,
  finished_at  timestamptz,
  result       jsonb,
  error        text
);
CREATE INDEX analytics_runs_pending_idx ON analytics_runs (id) WHERE status = 'pending';
