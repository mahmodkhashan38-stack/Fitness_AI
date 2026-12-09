# FIT-52: Workout editing and correction

Status: implemented on branch `fit-52-workout-editing`, not released. FIT-52 stays In Progress until
production. Android physical QA remains under FIT-53 (not verified).

## 1. What changed for the user

| Where | Before | Now |
|---|---|---|
| Active workout, recorded set | "Correct weight or reps" | Also **Correct time** (start and finish, time of day in the workout's time zone) and **Change set type** (warm-up ↔ working) on recorded sets. The set is marked *Corrected*. |
| Finished workout (History → details) | View, delete | **Edit workout**: weight, reps, set type, recorded times, add and remove sets, add, remove and reorder exercises, notes; Save / Cancel / Undo changes. |
| Totals, records, progress, analytics | Calculated when the workout finished | Recalculated on every saved edit (stored summaries are rebuilt by the server). |

Never changed by an edit: the workout's start and finish, status, time zone, routine, and the
routine's "last performed" date.

## 2. API

`PUT /api/users/me/workout-sessions/:id?status=completed`, body `{ revision, exercises }` (strict:
unknown fields, `restTimer`, `summary`, `corrected`, `planned` and metadata are refused with `400`).

| Case | Result |
|---|---|
| Finished workout, current revision | `200 { session, context, serverNow }`, revision + 1, summaries recalculated |
| Nothing changed | `200`, revision and `updatedAt` kept |
| Stale revision | `409 SESSION_REVISION_CONFLICT` with the server copy in `error.current` |
| Active workout | `409 SESSION_NOT_COMPLETED` (new) |
| Another user's or unknown id | `404` |
| `?status=` other than `completed` | `400` |
| Timeline rule broken (outside the workout, overlap, > 60 min, end before start, done set without reps) | `400` per field; nothing saved |
| Unchanged contract: `PUT /:id` without the query on a finished workout | `409 SESSION_COMPLETED` (as before) |

Implementation: `editCompletedSession` in `backend/src/services/session-service.ts` runs in a
transaction with the account write lock, loads by `_id` and `userId`, checks status and revision,
rebuilds the exercises with the existing identity rules (`buildSessionExercises`, mode `completed`),
checks the whole timeline against the stored start and finish, and saves; the schema's pre-validate
hook recalculates the session and exercise summaries. Records, progress, previous performance and
weekly analytics read those summaries and completed sessions, so they follow at once.

`corrected` is set by the server when a recorded set's weight, reps, type or times change, or when a
set is first recorded while editing a finished workout. Clients can't set it.

## 3. Time rules

- Times are entered as a time of day in the workout's own time zone (`session.timeZone`); the day is
  the workout's start day or the next one (workouts across midnight), whichever is inside the workout.
- A set must be inside the workout (finished workout: start to finish; active: start to now), at most
  60 minutes, finish after start, and must not overlap another timed set; an untimed set's logged time
  must not fall inside a timed set. Outside the workout is reported first.
- An empty start makes the set untimed (duration unknown). A set added to a finished workout is
  recorded untimed at the workout's finish; its time can then be corrected.
- Time split: active + rest + transition + unattributed = duration, always; correcting times moves time
  between these, never changes the duration.
- During a workout, correcting the set that a rest countdown follows moves the countdown's start to
  the new finish (or drops an already dismissed countdown).

## 4. Security and accessibility review

- Ownership on every query (`userId`); cross-account and unknown ids `404` (tested).
- Strict body parsing, no mass assignment: server-only fields refused; identities of stored items
  can't be swapped; another user's or a deleted custom exercise can't be added (snapshots kept).
- Transaction + account lock + revision: concurrent edits give exactly one `200` and one `409` (tested),
  edit-vs-delete race tested. Atomic rejection: an invalid edit changes nothing (tested).
- Existing write limit (60 writes/min per user) and authentication apply; signed out `401`.
- No new dependencies; no secrets; no production data used (isolated in-memory / local replica sets).

**Keyboard focus under sticky UI (WCAG 2.4.11), found and fixed.** Walking focus with Tab and Shift+Tab
on long pages showed controls scrolled entirely behind the sticky app header (Shift+Tab) and behind the
sticky action bar and the phone bottom navigation (Tab): 47 of 113 stops in the editor on a phone, and
also on workout details, Progress (period buttons) and the routine editor. The cause predates FIT-52
(the app had no scroll padding). Fix: `scroll-padding-top/bottom` on the page (`base.css`) for the
header, the bottom navigation and a sticky action bar, whose height `StickyActionBar` publishes as
`--sticky-actions-height` (used by the finished-workout editor, the active workout and the routine
editor). After the fix every focus stop on every probed page is clear of sticky UI and has a visible
focus ring. One exception is allowed by 2.4.11 and documented in the test: a text area is scrolled only as
far as its caret line, so it can be partly under the action bar but never hidden.

The earlier real-stack spec scans from the top of the page. At other scroll positions axe reports
`target-size` "partially obscured" only for controls that are scrolled under the sticky header or
action bar at that moment. They come clear by scrolling and, now, by keyboard focus. Regression coverage:
`e2e/focus-not-obscured.spec.ts` walks focus both ways on the editor, details, active workout and routine
editor (phone and desktop), and runs axe at 0/25/50/75/100 % scroll positions, where only that finding
is tolerated. Without the fix all four keyboard tests fail.

## 5. Tests (executed, 9 Dec 2026, final feature branch)

| Suite | Result |
|---|---|
| Backend (Vitest, real MongoDB replica set) | 817 passed, 40 files (new: `workout-editing.test.ts` 12 tests; 1 rewritten) |
| Frontend (Vitest) | 974 passed, 75 files (new: 25 tests in `set-times`, `finished-edit`, `history-edit`, `session-state`, `StickyActionBar`) |
| Playwright mocked, all projects | 321 passed, 88 skipped (see below), 0 failed in 13.6 min. FIT-52: `workout-editing` 10 and `focus-not-obscured` 8 passed (axe in light and dark) |
| Playwright real stack | 4 passed (`workout-editing` and `workout-lifecycle`, mobile-light and desktop-dark) |
| Lint, typecheck, builds, `verify:pwa` | Clean; PWA 41 precached files |

All 88 skipped tests are of the same kind: behaviour tests marked "theme-independent" (or
"layout-only") run in the two light projects and are skipped in the two dark ones, where the same
spec's appearance tests (axe, overflow, touch targets) still run. No FIT-52 behaviour test is skipped
in a light project.

Bundle against 0eb61ad: entry script +0.92 kB raw (+0.29 kB gzip), CSS +0.57 kB; the editor is a lazy chunk
(`WorkoutEditPage`, 15.9 kB / 5.7 kB gzip). Total JS+CSS +23.6 kB raw (+9.3 kB gzip), mostly lazy.

## 6. Compatibility and rollback (tested on isolated local databases)

| Scenario | Result |
|---|---|
| Production frontend (0eb61ad, builds the same `index-Cl7tUUZz.js` as production) + FIT-52 backend | Full real-stack lifecycle passed (2 projects): register, routines, workouts online and offline with autosave, finish, history, progress, delete, account deletion |
| New frontend + new backend | Editing in the app and through the API, active-workout time and type corrections |
| Roll back both to 0eb61ad, same database | Every finished workout, set, time, `corrected` flag and summary reads byte-identical; progress, personal records, weekly analytics, weekly exercise trend and previous performance identical; the old app shows History, details and Progress without console errors; the old API keeps finished workouts read-only (`409 SESSION_COMPLETED`) |
| Active workout corrected under the new backend, then rollback | Continues in the old app: next set autosaves, the workout finishes, the corrected set keeps its type and times; time split adds up |
| Stored data checked with the old (0eb61ad) Mongoose model | Every session (finished and active) passes the old schema validation, and the old code recalculates exactly the stored summaries, before and after rollback |
| Roll forward again | Data written under the old backend reads identically; it can be edited again |
| Wrong order: new frontend on the old backend | Saving an edit of a finished workout fails safely ("Couldn't save your changes", edits kept, nothing stored); a set-type correction during a workout saves; a time correction is refused ("Some changes weren't saved — A finished set's times can't be changed", kept on the device; changing it back saves again). No server data is lost, but this is why the backend goes first and the frontend is rolled back first |

43 automated checks in total (`compat.mjs`), all passed.

## 7. Release plan: Stages 8 and 9

Same procedure and script as Stages 1–7 (`docs/workout-release-procedure.md`, `release-stage.ps1`).

| # | Branch | Previous | Deploys | Contents |
|---|---|---|---|---|
| 8 | `release/8-fit-52-backend` | `release/7-fit-42-45-frontend` (= main) | API only (app identical) | The API commit, re-applied on main: only `backend/` (5 files) |
| 9 | `release/9-fit-52-frontend` | `release/8-fit-52-backend` | App | Everything else on `fit-52-workout-editing` (no `backend/` change); tree = the feature branch's tree |

1. **Stage 8**: merge → Render deploys the API; Cloudflare rebuilds an identical app. Verify with
   `verify.ps1 -Stage 8` (API only; also confirms the app has no editing UI yet).
2. **Stage 9**: only after Stage 8 passed in production. Merge → Cloudflare deploys the app. Verify with
   `verify.ps1 -Stage 9` (refuses to run before the editing UI is live), then the device checklist (section 8).

### Rollback

- Stage 9 problem: Cloudflare rollback to the version recorded before Stage 9. The API can stay.
- Stage 8 problem (or both): Cloudflare first (if Stage 9 is live), then Render rollback to the deploy
  recorded before Stage 8.
- Data: no migration, nothing to undo. Edited workouts stay valid and readable for the old code
  (section 6). After a backend rollback, finished workouts are read-only again, as before FIT-52.

## 8. QA checklist (physical devices, after Stage 9)

Windows, iPhone Safari, iPhone PWA (Android: FIT-53, not verified). Stage 7 checks are not repeated.

1. History → a workout → Edit workout opens; planned targets shown apart from the recorded values.
2. Change weight and reps; the set shows *Corrected*; Save; details, History card, Progress records follow.
3. Change a set to Warm-up; totals and records exclude it.
4. Correct time: the times shown are in the workout's time zone; a time outside the workout is refused
   ("Use a time during the workout.").
5. Add a set, remove a set (confirmation), add an exercise, remove an exercise, notes; Save.
6. Cancel with changes → leave warning; Undo changes restores everything.
7. Offline: the alert appears and Save is disabled; edits stay until online.
8. Two devices: edit on one, then save on the other → "This workout changed elsewhere" (load latest / overwrite).
9. During a workout: Correct time and Make a warm-up set on a recorded set; the rest countdown follows.
10. Light and dark, phone and desktop: no overflow, controls reachable, screen reader labels.
11. Hardware keyboard (Windows; iPad or iPhone with a keyboard if available): Tab and Shift+Tab through a long
    edit page: the focused control is never hidden under the header, the action bar or the bottom navigation.

## 9. Limitations (out of scope)

- The workout's start and finish can't be edited; no offline editing of finished workouts; no edit
  history (audit trail); no workout-level notes.
- The native time field follows the browser's locale (12- or 24-hour), while lists use 24-hour times.
- Scroll padding for focus is verified in Chromium; Safari supports `scroll-padding` for focus scrolling,
  so the device checklist row 11 confirms it there.
