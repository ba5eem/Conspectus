# Conspectus

**Observe. Analyze. Discover.**

Temporary, isolated common operating pictures for IoT field research. Each research event gets its own containerized environment (database, worker, network, volume and credentials) that is provisioned on schedule and destroyed at expiry with a deletion receipt.

> Status: under active development. See [ROADMAP.md](ROADMAP.md) and [PROGRESS.md](PROGRESS.md).

![Live operating picture](docs/screenshots/desktop-dark-event-map-map.jpg)

## Requirements

Docker (with Compose v2) and Git. Nothing else on the host: no Node, Postgres or Redis ([ADR 0001](docs/adr/0001-docker-only.md)).

## Quick start

```bash
docker compose up --build -d
```

- App: <http://conspectus.localhost:8080> (or <https://conspectus.localhost:8443> after `sh scripts/dev-certs.sh`; trust `infrastructure/dev-certs/ca.crt` to skip the warning)
- Each event also gets its own address: `http://<slug>.conspectus.localhost:8080`
- Dev inbox (login codes): <http://localhost:8025>

Optional monitoring: `docker compose --profile monitoring up -d`, then Grafana at <http://127.0.0.1:3030> (user `admin`, password `GRAFANA_ADMIN_PASSWORD`, dev default `conspectus-dev`) and Prometheus at <http://127.0.0.1:9090>.

```bash
docker compose run --rm test   # run the full test suite
docker compose down            # stop
scripts/cleanup.sh             # remove every Conspectus container, network and volume
```

More commands are in [AGENTS.md](AGENTS.md).

## Docs

[PRODUCT](PRODUCT.md) · [ARCHITECTURE](ARCHITECTURE.md) · [ROADMAP](ROADMAP.md) · [TESTING](TESTING.md) · [SECURITY](SECURITY.md) · [DEPLOYMENT](DEPLOYMENT.md) · [ADRs](docs/adr/) · [Traceability](docs/TRACEABILITY.md) · [Spec](docs/SPEC.md)

## License

Apache-2.0. See [LICENSE](LICENSE), [NOTICE](NOTICE) and [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md).
