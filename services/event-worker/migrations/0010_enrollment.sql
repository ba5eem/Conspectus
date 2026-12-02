-- Device onboarding (S22, ADR 0028): restricted enrollment tokens let devices register themselves.
CREATE TABLE enrollment_tokens (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name         text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  token_hash   text NOT NULL UNIQUE,
  token_prefix text NOT NULL,
  max_devices  int NOT NULL CHECK (max_devices BETWEEN 1 AND 100),
  used         int NOT NULL DEFAULT 0,
  expires_at   timestamptz NOT NULL,
  group_id     uuid REFERENCES device_groups (id) ON DELETE SET NULL,
  -- 'provisioning' = single-device code shown as a QR code (short expiry); 'enrollment' = shared token
  purpose      text NOT NULL DEFAULT 'enrollment' CHECK (purpose IN ('enrollment', 'provisioning')),
  created_by   text NOT NULL,
  revoked_at   timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE devices ADD COLUMN enrolled_via uuid REFERENCES enrollment_tokens (id) ON DELETE SET NULL;
-- Hash of the token replaced by the last rotation: diagnostics only ("device uses a rotated token"),
-- never accepted for authentication.
ALTER TABLE devices ADD COLUMN previous_token_hash text;
