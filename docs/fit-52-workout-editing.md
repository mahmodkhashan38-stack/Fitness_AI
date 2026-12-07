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

## 4. Security review

- Ownership on every query (`userId`); cross-account and unknown ids `404` (tested).
- Strict body parsing, no mass assignment: server-only fields refused; identities of stored items
  can't be swapped; another user's or a deleted custom exercise can't be added (snapshots kept).
- Transaction + account lock + revision: concurrent edits give exactly one `200` and one `409` (tested),
  edit-vs-delete race tested. Atomic rejection: an invalid edit changes nothing (tested).
- Existing write limit (60 writes/min per user) and authentication apply; signed out `401`.
- No new dependencies; no secrets; no production data used (isolated in-memory / local replica sets).

## 5. Tests (executed, 8 Dec 2026)

| Suite | Result |
|---|---|
| Backend (Vitest, real MongoDB replica set) | 817 passed, 40 files (new: `workout-editing.test.ts` 12 tests; 1 rewritten) |
| Frontend (Vitest) | 973 passed, 74 files (new: 24 tests in `set-times`, `finished-edit`, `history-edit`, `session-state`) |
| Playwright mocked, all 4 projects | 313 passed, 84 skipped by design, 0 failed (new `e2e/workout-editing.spec.ts`: 10 passed, axe in light and dark) |
| Playwright real stack | 4 passed (new `e2e-real-stack/workout-editing.spec.ts` on mobile-light and desktop-dark, plus the lifecycle spec) |
| fitness-verify stage 8 on the local real stack | 30 / 30 checks passed |
| Lint, typecheck, builds, `verify:pwa` | Clean; PWA 41 precached files |

Bundle: entry `index.js` +0.92 kB raw (+0.27 kB gzip). The editor is a lazy chunk
(`WorkoutEditPage`, 16.05 kB / 5.75 kB gzip). Total JS+CSS +23.2 kB raw (+9.3 kB gzip), mostly lazy.

## 6. Release plan

Two stages, backend first (the new frontend's corrections need the new API).

1. **Backend**: PR with the QA-results docs commit and the API commit. Merge → Render deploy. The
   old frontend is unaffected (it never sends changed times or `?status=completed`). Check: health,
   the old contract (`409 SESSION_COMPLETED` without the query), one workout in the app as usual.
2. **Frontend**: PR with the remaining commits. Merge → Cloudflare deploy. Run
   `fitness-verify` stage 8 (`verify.ps1 -Stage 8`), then the device checklist below.

### Rollback

- Frontend: Cloudflare rollback to the previous version (currently `bea671c9`).
- Backend: Render rollback to the previous deploy. Roll back the frontend first if both go.
- Data after rollback: edited workouts stay valid for the old code (same fields; `corrected` already
  existed; times meet the same timeline rules; summaries are stored). The old backend refuses time
  changes of recorded sets in active workouts and keeps `409 SESSION_COMPLETED` for finished ones, so
  the new frontend must not run against the old backend (it would show "Couldn't save your changes").

## 7. QA checklist (physical devices)

Windows, iPhone Safari, iPhone PWA (Android: FIT-53, not verified).

1. History → a workout → Edit workout opens; planned targets shown apart from the recorded values.
2. Change weight and reps; the set shows *Corrected*; Save; details, History card, Progress records follow.
3. Change a set to Warm-up; totals exclude it.
4. Correct time: the times shown are in the workout's time zone; a time outside the workout is refused.
5. Add a set, remove a set (confirmation), add an exercise, remove an exercise, notes; Save.
6. Cancel with changes → leave warning; Undo changes restores everything.
7. Offline: the alert appears and Save is disabled; edits stay until online.
8. Two devices: edit on one, then save on the other → "This workout changed elsewhere" (load latest / overwrite).
9. During a workout: Correct time and Change set type on a recorded set; the rest countdown follows.
10. Light and dark, phone and desktop: no overflow, controls reachable, keyboard and screen reader labels.

## 8. Limitations (out of scope)

- The workout's start and finish can't be edited; no offline editing of finished workouts; no edit
  history (audit trail); no workout-level notes.
- The native time field follows the browser's locale (12- or 24-hour), while lists use 24-hour times.
