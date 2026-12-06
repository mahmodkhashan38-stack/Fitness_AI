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

## Local environment

- Frontend: `.env.local` (copy of `.env.example`, git-ignored) with `VITE_API_BASE_URL=/api`. Without it the app sends no API requests.
- Backend: `backend/.env` (git-ignored) must use the development database `fitness_ai_dev` with its own restricted Atlas user (readWrite on that database only), set with `scripts/use-dev-database.ps1`. Never use the production database `fitness_ai` or its credentials locally (README, "Development database").
- Never print, log or paste connection strings, passwords or other secrets; report only non-secret facts (database name, host suffix).
- Automated tests use throwaway in-memory replica sets, never Atlas.

## Milestone-based workflow (from 27 Nov 2026)

- Related Jira tasks are delivered together as one milestone on one feature branch, with one pull request. Each task keeps its own Jira tracking (status, comments, acceptance criteria).
- No separate visual previews or intermediate approvals within an approved milestone. Reuse the existing design system.
- Run targeted tests while developing, and one full regression suite at the end (frontend and backend lint, typecheck, tests and build; Playwright with accessibility checks in both themes).
- Report only results, blockers and local testing instructions. Never push, merge or deploy without approval.

## Current status (update when it changes)

- Done and on `main`: FIT-27 (CI), FIT-32, FIT-33 (custom exercises API), FIT-34 (workout routines API).
- `main` is PR-only: the "Protect main" ruleset requires the three CI checks (frontend, backend, end-to-end), up-to-date branches and a pull request; force pushes and deletion are blocked.
- Merged, awaiting production verification: FIT-35–38 (Workouts page, routine editor, Add Exercise sheet, planned sets).
- Local, not pushed (GitHub access suspended): FIT-49 (`fit-49-backend-expand`, then `fit-49-frontend`; release in two steps) and the FIT-39–41 milestone (workout sessions API, active workout, timers) on `fit-39-41-workout-sessions`, based on FIT-49.
- Local, not pushed: the FIT-42–44 milestone (history, progress and records, weekly analytics; sign-out guard for unsaved workouts) on `fit-42-44-history-analytics`, based on `fit-39-41-workout-sessions`.
- Local, not pushed: FIT-45 (release readiness: FIT-26 Tailwind sources, real-stack browser tests, security and performance review) on `fit-45-release-readiness`, based on `fit-42-44-history-analytics`. Release plan: `docs/workout-release-qa-report.md`; step-by-step procedure: `docs/workout-release-procedure.md`. Follow-up: FIT-50 (FIT-49 contract phase).
- Follow-ups: FIT-47 (Node.js and npm install-script policy, due 31 Mar 2027), FIT-48 (intermittent Windows Design System tests, Low).
- Node.js standardisation and npm install-script approvals are tracked in FIT-47. Until then, don't change `.node-version`, `engines`, Render configuration, script approvals, dependencies or npm security settings.
- Merging into `main` auto-deploys (Render for `backend/**`, Cloudflare Workers Builds for the app). Check `docs/ci.md` before any push or merge.
- Don't start another task or milestone without explicit approval.
