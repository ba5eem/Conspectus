# CLAUDE.md

Persistent instructions for all work in this project.

@AGENTS.md

## Start of every session

1. Read `PROGRESS.md` to find the current milestone and the last incomplete task.
2. Read Section 0 of `docs/SPEC.md` (owner decisions). It overrides the rest of the spec. Read other spec sections only as the current task needs them.
3. Check `git status` and recent `git log`. Continue from where work stopped; don't redo completed work.

## Non-negotiables

- **Docker-only.** All application runtimes, dependency installs, builds, migrations and tests run in containers (`docker compose run --rm …` / `docker compose exec …`). Never install or use Node, npm, pnpm, Postgres, Redis or other app runtimes on the host. If Docker is unavailable, stop and say so.
- **Docker cleanup** targets only Conspectus resources (Compose project or `conspectus` labels). No global prune.
- **Public repo.** Never commit secrets, tokens, production config or research data.
- **Never** deploy, publish packages or images, run `terraform apply`, touch cloud resources, force-push `main`, or change repo settings without the owner's explicit authorization.

## Workflow

- Branch per feature, then open a PR with `gh`. When CI is green you may squash-merge your own PRs. Keep `main` green.
- Work autonomously through planning, implementation, testing and fixes within the current milestone. Make routine technical decisions yourself.
- Use the **scope-check rule** (spec §0.1) before anything outside the current milestone or larger than about 3 days of work.
- When a milestone is complete: stop, write the handoff, and ask what's next.
- Never remove or break existing validated functionality unless the owner asks. Run regression tests after significant changes.
- Never call something complete, tested or production-ready unless it was actually validated. Report failing, skipped and blocked tests honestly.
- Commit small units and update `PROGRESS.md` before long-running steps, since usage limits can end a session at any time.

## Completion reporting

At the end of each substantial task, report:

- The functionality implemented, and the PRs opened and merged.
- Testing and validation results, including failures.
- Outstanding issues or limitations.
- Significant technical decisions made independently (with ADR links).
