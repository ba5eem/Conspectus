# Extractable packages and how to publish them

Four folders in this repository are written to stand on their own (SPEC §0.4, §25). Each has a README, an Apache-2.0 LICENSE and Docker usage, and none imports anything from the rest of the repository. **Nothing has been published**: publishing packages or creating repositories needs the owner (SPEC §0.1, §0.10). This page is the procedure for when the owner decides to.

| Folder | Package name | Registry | Dependencies | Standalone check (2026-12-03) |
|---|---|---|---|---|
| `sdk/python` | `conspectus-sdk` | PyPI | none (optional `paho-mqtt`) | Installed alone into `python:3.12-slim`; `ping` against the public deployment |
| `sdk/javascript` | `@conspectus/sdk` | npm | none (optional peer `mqtt`) | Installed alone into `node:24-alpine`; `ping` against the public deployment |
| `services/simulator` | `@conspectus/simulator` (CLI) | npm, or a container image | optional `mqtt` | Built from its folder alone; HTTP, WebSocket and MQTT runs against a local stack, all accepted |
| `examples` | — (repository only) | — | curl, mosquitto clients, firmware toolchains | Shell scripts run in `curlimages/curl` and `eclipse-mosquitto` by `tests/integration/examples.test.ts`; MQTTS handshake against the public deployment |

The integration tests in this repository keep running against the in-repo copies (`tests/integration/sdk-js.test.ts`, the `sdk-python` Compose profile, `tests/integration/examples.test.ts`, simulator tests).

## Before any release (owner)

1. Decide names and owners: npm scope `@conspectus` (create the npm organization), PyPI project `conspectus-sdk`; check both are free.
2. Turn on 2FA on the npm and PyPI accounts. Prefer **trusted publishing** from GitHub Actions (PyPI trusted publishers; npm provenance) over long-lived tokens.
3. Set versions (`0.1.0` today) and write a changelog entry per package.
4. Run the package's tests and `sh scripts/security-scan.sh deps`.

## Option A: publish from this monorepo (simplest)

Each folder is already a valid package root.

```bash
# JavaScript SDK (dry run first; the real publish needs the owner's npm login)
docker run --rm -it -v "$PWD/sdk/javascript:/pkg" -w /pkg node:24-alpine sh -c 'npm pack --dry-run'
docker run --rm -it -v "$PWD/sdk/javascript:/pkg" -w /pkg node:24-alpine sh -c 'npm login && npm publish --access public --provenance'

# Simulator CLI (same pattern from services/simulator)

# Python SDK: build, check, upload
docker run --rm -it -v "$PWD/sdk/python:/pkg" -w /pkg python:3.12-slim sh -c \
  'pip install -q build twine && python -m build && twine check dist/* && twine upload dist/*'
```

Tag releases per package so they can move independently: `sdk-js-v0.1.0`, `sdk-python-v0.1.0`, `simulator-v0.1.0` (tags, not GitHub releases, unless the owner wants releases).

Simulator as a container image: build from `services/simulator` and push to a registry the owner controls (for example GHCR `ghcr.io/<owner>/conspectus-simulator:0.1.0`). Pushing images is publishing and needs the owner.

## Option B: split into separate repositories

If the owner wants each package in its own repository (the original §25 plan) while keeping history:

```bash
git subtree split --prefix=sdk/python -b split/sdk-python      # one branch per package
git push git@github.com:<owner>/conspectus-sdk-python.git split/sdk-python:main
```

Then in the new repository: add CI (its tests run against a Conspectus stack started from the main repository's `compose.yaml`, or against the public deployment with a test event), and replace the folder here with a short README pointing to it, or keep both and sync with `git subtree push`. Creating repositories changes the owner's GitHub account and needs the owner.

## What each package promises

- **SDKs:** timestamps taken when a reading is recorded, a persistent buffer, the same `message_id` on every retry (no duplicates stored), removal only after an acknowledgement, dead letters for rejected messages, backoff honouring `Retry-After`. They can't recover data a device never recorded.
- **Simulator:** sends only through the public ingestion API, so it can't do anything a real device couldn't; deterministic for a given seed.
- **Examples:** labelled by validation level; the firmware examples are **not hardware-validated**.
