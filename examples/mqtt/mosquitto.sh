#!/bin/sh
# MQTT over TLS with the mosquitto clients. QoS 1: the broker sends PUBACK only after the message is
# committed. Per-message results (accepted / duplicate / rejected) arrive on the ack topic.
# Usage: EVENT=my-event HOST=my-event.conspectus.example DEVICE_ID=device-001 DEVICE_TOKEN=cxd_... CA=ca.crt ./mosquitto.sh
set -eu
: "${EVENT:?}" "${HOST:?}" "${DEVICE_ID:?}" "${DEVICE_TOKEN:?}"
PORT="${PORT:-8883}"; TLS="--cafile ${CA:-/etc/ssl/certs/ca-certificates.crt}"
[ "${PLAIN:-}" = 1 ] && TLS="" && PORT="${PORT_PLAIN:-1883}"   # local development broker without TLS

mosquitto_sub -h "$HOST" -p "$PORT" $TLS -u "$EVENT" -P "$DEVICE_TOKEN" -i "$DEVICE_ID-ack" -q 1 -C 1 -W 15 \
  -t "conspectus/v1/$EVENT/devices/$DEVICE_ID/ack" &
sleep 1
mosquitto_pub -h "$HOST" -p "$PORT" $TLS -u "$EVENT" -P "$DEVICE_TOKEN" -i "$DEVICE_ID" -q 1 \
  -t "conspectus/v1/$EVENT/devices/$DEVICE_ID/telemetry" \
  -m "{\"message_id\":\"$DEVICE_ID-$(date +%s)\",\"timestamp\":\"$(date -u +%Y-%m-%dT%H:%M:%SZ)\",\"temperature\":21.5}"
wait
