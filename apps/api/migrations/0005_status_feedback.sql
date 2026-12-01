-- Status page and feedback (ADR 0020).
-- Health samples recorded every minute by the API (component ok/not ok); kept 90 days.
CREATE TABLE status_samples (
  at        timestamptz NOT NULL DEFAULT now(),
  component text NOT NULL,
  ok        boolean NOT NULL
);
CREATE INDEX status_samples_idx ON status_samples (component, at DESC);

-- Beta feedback. Diagnostics are only stored when the user ticked the consent box, after preview.
CREATE TABLE feedback (
  id            bigserial PRIMARY KEY,
  user_id       uuid REFERENCES users (id) ON DELETE SET NULL,
  email         text NOT NULL,
  kind          text NOT NULL CHECK (kind IN ('bug', 'feature', 'usability', 'other')),
  message       text NOT NULL CHECK (length(message) BETWEEN 3 AND 4000),
  page          text,
  diagnostics   jsonb,
  status        text NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'triaged', 'planned', 'resolved', 'wontfix')),
  category      text,
  operator_note text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  resolved_at   timestamptz
);
CREATE INDEX feedback_status_idx ON feedback (status, created_at DESC);
