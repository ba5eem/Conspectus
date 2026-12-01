-- LoRaWAN network-server integrations (ADR 0016).
-- A device can be matched to LoRaWAN uplinks by its DevEUI (lowercase hex, unique per event).
ALTER TABLE devices ADD COLUMN dev_eui text UNIQUE CHECK (dev_eui ~ '^[0-9a-f]{16}$');

-- One credential per network-server integration (The Things Stack or ChirpStack webhook).
CREATE TABLE integrations (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind         text NOT NULL CHECK (kind IN ('ttn', 'chirpstack')),
  name         text NOT NULL,
  decoder      text NOT NULL CHECK (decoder IN ('network', 'cayenne-lpp', 'none')),
  token_hash   text NOT NULL UNIQUE,
  token_prefix text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  revoked_at   timestamptz,
  last_seen_at timestamptz,
  uplinks      bigint NOT NULL DEFAULT 0,
  accepted     bigint NOT NULL DEFAULT 0,
  rejected     bigint NOT NULL DEFAULT 0,
  ignored      bigint NOT NULL DEFAULT 0,
  last_error   text
);
