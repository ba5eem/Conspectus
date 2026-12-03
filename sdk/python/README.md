# Conspectus SDK for Python

Buffered, retrying, idempotent telemetry upload for Conspectus events. Standard library only; MQTT needs `paho-mqtt` (`pip install "conspectus-sdk[mqtt]"`). Python 3.9+.

```python
from conspectus import Client, ping, enroll

BASE = "https://coastal-survey.conspectus.example"   # your event's address (Connect panel)
ping(BASE, TOKEN)                                      # tests the token, stores nothing

client = Client(BASE, token=TOKEN, device_id="buoy-07", buffer_path="/var/lib/buoy/conspectus.db")
client.record({"temperature": 21.4, "lat": 10.31, "lon": 123.97})   # timestamp + message_id set now
result = client.flush()            # or client.start(interval_s=10) for background sending
print(result.accepted, result.remaining, client.dead_letters())
```

Self-registration with an enrollment token or a QR provisioning code:

```python
device = enroll(BASE, "cxe_...", "buoy-07", name="Buoy 7")   # returns the device token once: store it
```

MQTT (QoS 1; PUBACK only after the data is committed; per-message results from the ack topic):

```python
from conspectus import Client, MqttTransport
t = MqttTransport("coastal-survey.conspectus.example", 8883, "coastal-survey", "buoy-07", TOKEN, ca_file="ca.crt")
client = Client(BASE, TOKEN, device_id="buoy-07", transport=t)
```

## Guarantees and limits

| Behaviour | How |
|---|---|
| Measurement timestamps preserved | Taken at `record()` time (or passed explicitly) and never changed |
| No duplicates | `message_id` assigned at `record()`; retries reuse it; the platform reports `duplicate` |
| Persistent offline buffer | SQLite (`buffer_path`); survives restarts and power loss; bounded by `max_buffered` (oldest dropped, counted in `stats["dropped"]`) |
| Acknowledgement | A message leaves the buffer only when acknowledged `accepted` or `duplicate` (durably stored) |
| Rejected data | Moved to `dead_letters()` with the validation errors; never retried blindly |
| Retries | Exponential backoff with jitter (1 s → 60 s), `Retry-After` honoured, batches shrink to the server's rate allowance |
| Credential problems | `ConspectusAuthError` (401/403/404); data stays buffered |
| Not covered | Data the device never recorded can't be recovered. WebSocket transport: use the JavaScript SDK. |

## Run with Docker

Install this folder into a throwaway container (from `sdk/python`):

```bash
docker run --rm -v "$PWD:/sdk:ro" python:3.12-slim sh -c 'cp -r /sdk /tmp/sdk && pip install -q /tmp/sdk && \
  python -c "import sys; from conspectus import ping; print(ping(sys.argv[1], sys.argv[2]))" \
  https://<event>.conspectus.cyclebyte.dev cxd_<token>'
```

The repository's own tests use `Dockerfile` in this folder: `docker compose --profile sdk run --rm sdk-python`.

## Validation

Tested against a running Conspectus stack in Docker (`docker compose --profile sdk run --rm sdk-python`): ping, batching, timestamp preservation, offline buffer across a restart, backoff, duplicates, dead letters, enrollment, rate limiting and MQTT. Not tested on physical devices.

License: Apache-2.0.
