# Conspectus device simulator

Simulated devices that send telemetry to a [Conspectus](https://github.com/ba5eem/Conspectus) event through the **real ingestion API**: HTTPS, WebSocket, MQTT (plain or TLS), or The Things Stack and ChirpStack webhooks. Movement follows deterministic scenarios, so the same seed always produces the same data.

This folder is self-contained: Node 24 built-ins plus an optional `mqtt` package. It is also built into the Conspectus app image and used by the in-app simulator.

## Run with Docker

```bash
docker build -t conspectus-simulator .
docker run --rm conspectus-simulator --help
```

Against a public deployment, with two devices registered in an event (Devices tab → add device, copy the token):

```bash
docker run --rm conspectus-simulator \
  --api https://conspectus.cyclebyte.dev --event my-event \
  --device buoy-1:cxd_xxxxxxxx --device buoy-2:cxd_yyyyyyyy \
  --live --steps 30 --interval 10000 --scenario random_walk
```

Inside the Conspectus development stack it runs as a Compose service: `docker compose --profile sim run --rm simulator --event <slug> --device <id>:<token>`.

## Options

| Option | Default | Meaning |
|---|---|---|
| `--api URL` | `$API_URL` or `http://api:3000` | API base URL |
| `--event SLUG` | — | Event slug (required) |
| `--device ID:TOKEN` | — | Device credentials, repeatable |
| `--devices FILE` | — | JSON `[{"deviceId","token"}]`, e.g. the CSV registration output |
| `--protocol P` | `http` | `http`, `ws`, `mqtt`, `ttn` or `chirpstack` (webhooks: `--device <DevEUI>:<integration token>`) |
| `--mqtt URL` | `$MQTT_URL` or `mqtt://api:1883` | Broker; `mqtts://<host>:8883` for TLS |
| `--ws URL` | from `--api` | WebSocket base URL |
| `--scenario KIND` | circular orbits | `stationary`, `random_walk`, `waypoints`, `formation`, `vehicle` |
| `--seed N` | `42` | Random seed |
| `--lat`, `--lon` | Cebu, PH | Centre of movement |
| `--steps N` | `60` | Number of readings per device |
| `--interval MS` | `1000` | Wall-clock delay between steps |
| `--step-seconds S` | `10` | Measurement spacing (the free tier allows one reading per device every 10 s) |
| `--live` | off | Timestamp with the current time instead of back-filling history |

Exit code 0 when every message was accepted, 2 when some were rejected (reasons are printed).

## Validation

Tested inside the Conspectus repository against the full stack in Docker (CLI and scenario unit tests, simulator integration tests). The standalone image is checked by building this folder alone and running it against a stack.

## License

Apache-2.0. See [LICENSE](LICENSE).
