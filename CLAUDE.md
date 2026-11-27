# CLAUDE.md — Fitness AI working rules

These rules are permanent. They apply to every session in this repository.

## Working rules

- Minimize token consumption. Don't repeat context that is already known.
- Keep responses and reports concise.
- Jira (project FIT) is the source of truth for tasks.
- Work on one task at a time.
- Preserve the existing architecture, security and code quality.
- Avoid unnecessary changes and dependencies.
- Run the relevant tests. Never hide failures with skips, retries or raised timeouts.
- Reports contain only: changed files, test results, remaining issues and Git status.
- Never commit, push, deploy or start another task without explicit approval.
- Preserve unrelated user changes. Never overwrite or commit them.
- Explain important technical decisions and the reasoning behind them.

## Current status (update when it changes)

- FIT-32 (muscle diagram SVG) and FIT-27 (CI) are Done and on `main`.
- `main` is PR-only: the "Protect main" ruleset requires the three CI checks (frontend, backend, end-to-end), up-to-date branches and a pull request; force pushes and deletion are blocked.
- FIT-33 (custom exercises API) is In Progress on branch `fit-33-custom-exercises`.
- Node.js standardisation and npm install-script approvals are tracked in FIT-47 (due 31 Mar 2027). Until then, don't change `.node-version`, `engines`, Render configuration, script approvals, dependencies or npm security settings.
- Merging into `main` auto-deploys (Render for `backend/**`, Cloudflare Workers Builds for the app). Check `docs/ci.md` before any push or merge.
- Don't start another task without explicit approval.
