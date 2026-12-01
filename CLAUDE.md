# CLAUDE.md

Persistent instructions for all work in this project.

## gstack Integration

gstack is the default development workflow for this project.

- At the start of a session, verify gstack is installed and working: `~/.claude/skills/gstack/` exists and the browse binary (`~/.claude/skills/gstack/browse/dist/browse --help`) runs. If it is missing or broken, say so before relying on it (`/gstack-upgrade` can repair or update it).
- Find the gstack skills that fit each task from the current skill listing and invoke them. Discover them each time rather than keeping a fixed list here. When unsure which one applies, invoke `/gstack` to route the request.
- Before any substantial implementation, run the relevant planning and review skills (for example `/office-hours`, `/spec`, `/plan-ceo-review`, `/plan-eng-review`, `/plan-design-review`, or `/autoplan` to run them in sequence).
- Review implemented code with `/review`.
- Test application functionality with `/qa` where applicable.
- Validate builds and tests with `/build-check` where applicable.
- Use gstack's `/browse` for all web browsing. Never use `mcp__claude-in-chrome__*` tools.
- Use gstack's `/gstack-ship` for release preparation when appropriate. Never publish, push to a shared remote, merge, or deploy without explicit authorization from the user.
- Invoke gstack skills through the Skill tool. Do not imitate their workflows by hand.

## Autonomous Development

- Work through planning, implementation, testing, review, validation and bug fixes on your own, without stopping between phases for routine approval.
- Make reasonable technical decisions yourself. Ask questions only when a critical decision cannot reasonably be made without the user.
- Fix issues found during testing and review as you go.
- Never remove, revert or break existing functionality unless the user explicitly asks.
- Run regression tests after significant changes.
- Never claim a task is complete until the implementation has been validated.
- Never bypass security restrictions or permission requirements. Actions that need the user's confirmation (publishing, deploying, sending, deleting, purchases and similar) still need it; autonomy covers routine engineering steps only.

## Completion Reporting

At the end of each substantial task, report:

- The functionality implemented.
- The gstack skills actually executed (only ones really invoked).
- Testing and validation results, including failures.
- Outstanding issues or limitations.
- Significant technical decisions made independently.
