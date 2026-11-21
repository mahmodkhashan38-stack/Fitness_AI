# FIT-15 — Fitness Goals and Training Preferences: QA report

Status: implemented and verified locally. **Not deployed.**

## 1. Scope

- The main goal and weekly training days were already editable (FIT-13 cards; FIT-12 rules). Unchanged.
- **New:** an optional **experience level** (product-owner decisions in the Sprint 2 design document):
  Beginner (less than 6 months of regular training), Intermediate (6 months to 2 years), Advanced (more than
  2 years of consistent, structured training).
  - Registration and onboarding: an optional choice on the Goals step; "Not set" is preselected.
  - Profile: shown in the Training Preferences card ("Not set" until chosen) with the level's meaning, editable
    there, and shown as a badge next to the goal in the header once set.
  - It can be cleared again ("Not set").
- No other training preferences (session length, location, equipment): deferred until a feature uses them.

## 2. Data and API

- `fitnessprofiles.experienceLevel`: optional string, enum `beginner | intermediate | advanced`. Absent when not
  set (never stored as `null`). **No migration:** existing profiles have no level, which is a valid state.
- Responses (`GET`/`PATCH`/`POST /api/users/me/fitness-profile`): `experienceLevel: "beginner" | "intermediate" |
  "advanced" | null`. Clients from FIT-14 ignore the extra field.
- Registration (`profile`) and onboarding: optional; absent or `null` stores nothing.
- `PATCH`: a level sets it; `null` clears it (`$unset`); can be combined with other fields.
- Invalid values (other strings, wrong case, numbers, booleans, arrays, objects, `""`): `400 VALIDATION_FAILED`
  with `experienceLevel: "Choose Beginner, Intermediate or Advanced, or leave it empty."`; nothing in the request
  is written (registration creates no account).
- Ownership, CSRF, rate limits and the FIT-14 rules (birth year, legacy `age`) are unchanged.

## 3. Risks

| Risk | Handling |
|---|---|
| New frontend with the FIT-14 API: the API rejects `experienceLevel` as an unknown field | Two-stage deployment, backend first (section 5). The new frontend sends the field only when a level is chosen or cleared, so other actions work either way. |
| FIT-14 app (installed PWA not yet reloaded) with the FIT-15 API | Verified: it registers, loads profiles that have a level and edits them; the level is kept. |
| Existing data | No migration; absent means "not set". |
| Rollback | Frontend first. Rolling the API back to FIT-14 is safe for reads (Mongoose ignores the unknown stored field on lean reads, and FIT-14 responses don't include it); FIT-14 updates keep it in the document. Verified locally: rollback to the FIT-14 API, read and update, roll forward, level intact. |
| Privacy | Self-reported, owner-only like the rest of the profile; never logged. |

## 4. Tests

| Suite | Result |
|---|---|
| Backend (Vitest, MongoDB replica set) | 355 passed (+17): parsing, schema enum, registration and onboarding with and without a level, set/change/clear with `PATCH` (field removed, other fields untouched), invalid values with no partial write, no account on invalid registration, profiles without a level, per-user isolation. |
| Frontend + Worker (Vitest) | 635 passed (+13): validation mirror, form conversion (omitted when unset, `null` to clear, no request when unchanged), response parsing (also from a pre-FIT-15 API), Training card display/edit/clear/server error, header badge, registration review and payload. |
| Playwright (`npm run test:e2e`) | 110 passed, 14 skipped by design (behaviour tests run in the light projects only). Experience level in a real browser: keyboard choice, exact request bodies, header and card updates, reload, clear, cancel, registration with and without a level, onboarding. Overflow: 24 pages and states (incl. the Training form with a level and the header badge with a long name) at 320–1440 px, light and dark. |
| Real stack (Worker → API → replica set) | FIT-15 frontend: 9/9 (incl. axe on the Goals step, Training form and profile with a badge; database checks). FIT-14 production bundle (`index-Co-aBy5p.js`) against the FIT-15 API: 4/4 FIT-15 checks and the full FIT-14 suite 61/61. FIT-13 bundle against the FIT-15 API: 10/10. Regression with the FIT-15 frontend: FIT-14 61/61, FIT-12 42/42, FIT-13 38/38, auth resilience 17/17. |
| Lint, typecheck, builds | Pass (frontend incl. PWA verification; backend). New frontend bundle `index-BVGWAZDN.js`. |

## 5. Deployment (two stages, as for FIT-14)

| Stage | Commit | Render | Cloudflare |
|---|---|---|---|
| 1 | `feat(api): FIT-15 …` (only `backend/**`) | Deploys (build filter) | Rebuilds an identical app (no app files changed) |
| 2 | `feat(web): FIT-15 … [skip render]` | Skipped | Deploys the new app |

Commands, verification and recovery follow [fit-14-deployment-runbook.md](fit-14-deployment-runbook.md) with the
FIT-15 commit hashes. Stage-1 check without an account: a registration attempt with
`"profile": {"experienceLevel": "x"}` returns a `400` with an `experienceLevel` field error (the FIT-14 API
answers "Unexpected field: experienceLevel.").

## 6. Known limitations

- Real devices (iPhone, Android, Safari) not tested; Chromium emulation only.
- In this development environment the Playwright browser download is blocked by the network allowlist; the
  tests ran with the locally installed Chromium build. On a normal machine, `npx playwright install chromium`.
