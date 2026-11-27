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

- FIT-32 (muscle diagram SVG): Done. Committed locally as `5050891` (not pushed).
- Development resumed 27 Nov 2026. FIT-27 (CI) is In Progress until the GitHub CI run is verified.
- Node.js standardisation and npm install-script approvals are deferred to FIT-27. Until then, don't change `.node-version`, `engines`, Render configuration, script approvals, dependencies or npm security settings.
- Don't start FIT-33 or any other task without explicit approval.
- Pushing `main` auto-deploys (Render for `backend/**`, Cloudflare Workers Builds for the app). Check `docs/ci.md` before any push.
