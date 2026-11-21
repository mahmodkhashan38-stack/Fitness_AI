# FIT-16 — Body Weight History and Account Security: QA report

Status: implemented and verified locally. **Not deployed.**

## 1. Scope

Product-owner decisions are recorded in the Sprint 2 design document.

- **Weight history** (new Weight History card after Body Information):
  - A summary (latest weight and its date, change since the first entry), an SVG chart of up to the 90
    most recent entries, and a list (10 entries, then "Show all").
  - Add an entry (date, today at most; weight in kg). Edit an entry in place. Delete an entry after confirming.
  - The latest entry is the current weight. Saving a weight in the Body Information card records that day's entry.
  - Existing users start with an empty history: nothing is backdated.
- **Account security** (new Security card after Account Settings):
  - Change password: current password required; new password 12–128 characters, the registration rules, and
    different from the current one. This device stays signed in with a new token; all other sessions end.
  - Active sessions: device label (for example "Chrome on Windows") and last activity; "This device" first; end
    any other session.
  - Log out everywhere: asks for confirmation, ends every session including this one, then opens the login page.
- Not in scope: notes on entries, units other than kg, IP address or location on sessions, email changes, FIT-17.

## 2. Data and API

### Collections

| Change | Details |
|---|---|
| New `weightentries` | `userId`, `date` (`YYYY-MM-DD`), `weightKg` (30–300, rounded to 0.1), timestamps. Unique `{ userId: 1, date: -1 }`, created at start-up like the other indexes. |
| `sessions` | Optional `device` (label, at most 60 characters) and `lastActiveAt` (refreshed at most every 5 minutes). Sessions from before FIT-16 have neither. |
| `fitnessprofiles` | Unchanged schema. `weightKg` is kept equal to the latest entry. |

No migration. Every new field is optional, and an empty history is a valid state.

### Weight entries (`requireAuth`; the user id comes only from the session)

| Request | Response |
|---|---|
| `GET /api/users/me/weight-entries` | `200 { entries: [{ id, date, weightKg, createdAt, updatedAt }], total }`, newest first, at most 1000 |
| `POST …` `{ date, weightKg }` | `201 { entry, profile }` |
| `PATCH …/:id` `{ date?, weightKg? }` (at least one) | `200 { entry, profile }` |
| `DELETE …/:id` | `200 { profile }` |

Errors:

- `400 VALIDATION_FAILED` with field messages:
  - "Enter a date." / "Enter a valid date." / "Enter a date after 1900." / "The date can’t be in the future."
  - "Weight must be between 30 and 300 kg."
  - Unknown fields are rejected.
- `409 WEIGHT_ENTRY_EXISTS` with `fields.date`: "You already have an entry for this day. Edit that entry instead."
- `404 WEIGHT_ENTRY_NOT_FOUND`: a malformed id, a missing entry, or **another user's entry** (they are
  indistinguishable).
- `409 ONBOARDING_REQUIRED` when the user has no profile.

"The future" is checked against the latest calendar day anywhere on Earth (UTC+14), so a user in any time zone
can record today.

### Weight recorded from the profile

Registration (`profile.weighedOn`), onboarding and `PATCH /api/users/me/fitness-profile` accept an optional
`weighedOn` (the user's local day). In a `PATCH` it must come with `weightKg` ("Send weighedOn together with
weightKg."). The profile and that day's entry are written in one transaction.

Clients that don't send `weighedOn` (installed FIT-15 apps) get the UTC day. The new frontend sends it only when
the weight changed.

### Account security

| Request | Response |
|---|---|
| `GET /api/auth/sessions` | `200 { sessions: [{ id, device \| null, createdAt, lastActiveAt \| null, current }] }`, current first |
| `DELETE /api/auth/sessions/:id` | `204`. `404 SESSION_NOT_FOUND` (also another user's session). `400 CURRENT_SESSION` for this device (use logout). |
| `POST /api/auth/logout-all` | `204`, every session deleted, cookie cleared |
| `POST /api/auth/password` `{ currentPassword, newPassword }` | `200 { endedSessions }` with a new session cookie. A wrong current password returns `400` with `fields.currentPassword` "Your current password is incorrect." |

Password-change rules:

- The new hash, the deletion of all sessions and the new session are written in one transaction, so a failure
  leaves the old password and sessions intact.
- Wrong current passwords are rate-limited: 5 failures per 15 minutes per user, then `429`. Successful changes
  don't count.
- Neither password is ever logged; logs carry only the request id and outcome.

CSRF (Origin allowlist, JSON-only bodies), proxy gate and existing rate limits apply to every new route.

## 3. Risks

| Risk | Handling |
|---|---|
| New frontend with the FIT-15 API, which rejects `weighedOn` as an unknown field | Two-stage deployment, backend first (section 5). |
| FIT-15 app (installed PWA not yet reloaded) with the FIT-16 API | Verified: registration, onboarding and weight edits work. Its entries use the UTC day. |
| Older history entries overwriting the current weight | Only the latest date counts. Adding an older entry never changes the current weight (tested). |
| Two entries for one day (concurrent requests) | Unique index plus transaction; the second request gets `409` (tested). |
| Ending sessions of another user | Every query is filtered by the session's user id; another user's id answers `404` (tested). |
| Privacy | Weights are owner-only and never logged. Device labels hold no IP address, location or raw User-Agent. |
| Rollback of the API to FIT-15 after stage 1 | Safe for reads, logins and sessions (extra session fields are ignored). Weights saved during the rollback update only the profile, so the history misses them. After rolling forward, run the reconciliation below **before** users edit their history. Verified locally (section 4). |

### Reconciliation (only after the API ran as FIT-15 again)

This runs in `mongosh` against the production database. It is idempotent. For every profile whose weight was
saved after its latest entry and differs from it, it records that weight as an entry on the UTC day it was saved.

```js
let recorded = 0
for (const profile of db.fitnessprofiles.find({})) {
  const latest = db.weightentries.find({ userId: profile.userId }).sort({ date: -1 }).limit(1).toArray()[0]
  if (!latest || latest.weightKg === profile.weightKg || profile.updatedAt <= latest.updatedAt) continue
  const now = new Date()
  db.weightentries.updateOne(
    { userId: profile.userId, date: profile.updatedAt.toISOString().slice(0, 10) },
    { $set: { weightKg: profile.weightKg, updatedAt: now }, $setOnInsert: { createdAt: now } },
    { upsert: true },
  )
  recorded += 1
}
print({ recorded })
```

Profiles without any entry are skipped on purpose: they keep starting with an empty history.

## 4. Tests

| Suite | Result |
|---|---|
| Backend (Vitest, MongoDB replica set) | 414 passed (+59). Date and weight rules (incl. UTC+14 and 1900 bounds); entries recorded at registration, onboarding and `PATCH`; add, edit, delete; the latest entry is the current weight; duplicates; ownership; auth; CSRF; no weights in logs; the index. Device labels; password rules; listing and ending sessions; logout-all; password change (transaction, other sessions ended, new cookie); rate limit `429`; no passwords in logs. |
| Frontend + Worker (Vitest) | 681 passed (+46). Weight and password utilities; API parsers and error copy; Weight History and Security cards (add, errors, edit, delete confirmation, focus, password change, end session, log out everywhere); Profile page with seven sections; `weighedOn` in registration, onboarding and Body Information. |
| Playwright (`npm run test:e2e`) | 148 passed, 28 skipped by design (behaviour tests run only in the light projects). New specs: `weight-history.spec.ts`, `account-security.spec.ts`. Overflow at 320–1440 px, light and dark, now also covers the history card (with errors, editing, delete confirmation), the password form with errors, and the log-out-everywhere confirmation. |
| Real stack (Worker → API → replica set) | FIT-16 frontend: 22/22 (axe on both cards, database checks, UTC+14 entry date, session labels, password change, log out everywhere, rate limit, overflow). FIT-15 production bundle (`index-BVGWAZDN.js`) against the FIT-16 API: 5/5, FIT-15 suite 9/9, FIT-14 suite 61/61. FIT-13 bundle against the FIT-16 API: 10/10. Regression with the FIT-16 frontend: FIT-14 61/61, FIT-12 42/42, FIT-13 38/38, auth resilience 17/17. |
| Recovery drill | 11/11. FIT-16 API, then the FIT-15 API (profile, weight save, logout, login), then FIT-16 again. Reconciliation records the missing weight; later older entries don't overwrite the current weight; a second run records nothing. |
| Lint, typecheck, builds | Pass (frontend incl. PWA verification; backend). New frontend bundle `index-BJzMZ2Up.js`. The stage-1 commit builds byte-for-byte the production FIT-15 app (`index-BVGWAZDN.js`). |

## 5. Deployment (two stages, as for FIT-14 and FIT-15)

| Stage | Commit | Render | Cloudflare |
|---|---|---|---|
| 1 | `feat(api): FIT-16 …` (only `backend/**`) | Deploys (build filter) | Rebuilds an identical app (`index-BVGWAZDN.js`) |
| 2 | `feat(web): FIT-16 … [skip render]` | Skipped | Deploys the new app |

Commands, verification and recovery follow [fit-14-deployment-runbook.md](fit-14-deployment-runbook.md) with the
FIT-16 commit hashes.

Stage-1 checks need no account:

- `POST /api/users/me/weight-entries` without a session returns `401` (the FIT-15 API returns `404`).
- A registration attempt with `"profile": {"weighedOn": "x"}` returns `400` with a `weighedOn` field error. The
  FIT-15 API answers "Unexpected field: weighedOn."

The `weightentries` index is created when the new API starts. Check the Render log for a clean start.

## 6. Known limitations

- Real devices (iPhone, Android, Safari) not tested; Chromium emulation only (planned for FIT-17).
- The history list returns at most the 1000 newest entries (about three years of daily entries); there is no
  per-user cap on stored entries yet.
- Sessions created before FIT-16 show "Unknown device" and no last activity until they end or the user signs in
  again.
- Weights saved by FIT-15 apps are dated by the UTC day, which can differ from the user's day near midnight.
- Tailwind's automatic source detection also scans `backend/` and `docs/`, so a backend or documentation change
  that happens to contain a utility-class name (a variable named after a display utility did) changes the
  frontend CSS and bundle hash. FIT-16 avoids it (the stage-1 build was checked); limiting the scanned sources
  with `@source` is a candidate for FIT-17.
- In this development environment the Playwright browser download is blocked by the network allowlist; the
  tests ran with the locally installed Chromium build. On a normal machine, `npx playwright install chromium`.
