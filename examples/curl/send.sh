#!/bin/sh
# Send one measurement with curl. Usage: EVENT_HOST=https://my-event.conspectus.example DEVICE_TOKEN=cxd_... ./send.sh
set -eu
: "${EVENT_HOST:?set EVENT_HOST}" "${DEVICE_TOKEN:?set DEVICE_TOKEN}"
DEVICE_ID="${DEVICE_ID:-device-001}"
NOW=$(date -u +%Y-%m-%dT%H:%M:%SZ)
MSG_ID="${DEVICE_ID}-$(date -u +%s)-$$"

# 1. Test the token (stores nothing)
curl -fsS -H "Authorization: Bearer $DEVICE_TOKEN" "$EVENT_HOST/api/v1/ping"; echo

# 2. Send. Retry with the SAME message_id until you get HTTP 200 (duplicates are reported, not stored twice).
for attempt in 1 2 3 4 5; do
  code=$(curl -sS -o /tmp/conspectus-resp.json -w '%{http_code}' -X POST "$EVENT_HOST/api/v1/telemetry" \
    -H "Authorization: Bearer $DEVICE_TOKEN" -H "Content-Type: application/json" \
    -d "{\"message_id\":\"$MSG_ID\",\"device_id\":\"$DEVICE_ID\",\"timestamp\":\"$NOW\",\"temperature\":21.5}") || code=000
  if [ "$code" = 200 ]; then cat /tmp/conspectus-resp.json; echo; exit 0; fi
  case "$code" in 401|403|404) echo "not retrying: HTTP $code"; cat /tmp/conspectus-resp.json; exit 1;; esac
  sleep $((attempt * attempt))   # backoff: 1, 4, 9, 16 s (429/5xx/network)
done
echo "gave up; keep the message and retry later"; exit 1
