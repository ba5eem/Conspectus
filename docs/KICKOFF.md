Paste the block below into Claude Code, from /Users/baseem/code/conspectus.

---

/goal Milestone M0 and then Milestone M1 from docs/SPEC.md Section 0.1 are complete: every M1 item has a passing automated test, `docker compose run --rm test` (or the documented equivalent) passes, a full event lifecycle (provision → ingest → teardown) is demonstrated with `docker ps`, `docker network ls` and `docker volume ls` output showing the event's resources created and then removed, all work is merged to main through green PRs, and PROGRESS.md plus the M1 handoff are written — or stop and report when a scope check needs my answer, when you need something only I can provide, or after 80 turns

Context: this is a fresh, empty public repo for Conspectus. Read CLAUDE.md, then docs/SPEC.md Section 0 (my decisions; they override the rest of the spec). The rest of the spec is the long-term vision; use only the parts the current milestone needs.

Start with M0: verify Docker, create AGENTS.md, PRODUCT.md, ARCHITECTURE.md, ROADMAP.md (with M0, M1 and stretch tiers), PROGRESS.md, SECURITY.md, TESTING.md, DEPLOYMENT.md, docs/adr/, README.md, LICENSE (Apache-2.0), and a requirements traceability checklist. Keep AGENTS.md concise: constraints and commands, not a copy of the spec. Then build the Compose foundation and continue into M1.

My machine: 8 GB Mac, Docker limited to 4 GB, about 35 GB free disk. Keep the default stack lean.
