# ADR 0001: Docker-only development and runtime

Status: accepted (2026-12-01)

## Context
The owner requires that the platform be reproducible on a host with only Docker and Git, and that nothing (Node, Postgres, Redis) be installed on the dev Mac (8 GB, Docker capped at 4 GB).

## Decision
All services, dependency installs (`docker compose run --rm tools npm …`), migrations (`migrate` service), tests (`test` service) and builds run in containers. Heavy tooling sits behind Compose profiles. Host-side tools are limited to `docker`, `git`, `gh` and `curl`. Cleanup touches only the Compose project `conspectus` and resources labelled `io.conspectus.managed=true` (`scripts/cleanup.sh`).

## Consequences
The first build is slower. The dev loop is `docker compose up --build`. CI uses the same Compose files, so CI and local runs match.
