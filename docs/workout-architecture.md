# Workout Management — data architecture (FIT-30, WM-1)

Status: **implemented** (data foundation: models, indexes, rules, account deletion; exercise catalog, FIT-31,
section 9). No endpoints or screens yet; those follow in the tasks listed at the end. Epic: FIT-29.

Code: `backend/src/workouts/rules.ts` (vocabulary, limits, value rules, loading conventions), `backend/src/workouts/timeline.ts`
(timer rules, time split, summaries), `backend/src/models/{custom-exercise,workout-routine,workout-session,workout-parts}.ts`,
`backend/src/services/account-write-guard.ts`. Tests: `backend/tests/workout-*.test.ts`, `account-deletion.test.ts`.

## 1. Decisions

| # | Decision | Why |
|---|---|---|
| D1 | Three collections: `customexercises`, `workoutroutines`, `workoutsessions`. Exercises and sets are **embedded** in their routine or session. | They are always read and written together and their number is bounded. Separate collections would need joins and multi-document transactions for every save and protect nothing. |
| D2 | **Routines are templates, sessions are records.** Starting a workout copies the routine's exercises (with their names) into the session. | Editing or deleting a routine, or renaming or deleting a custom exercise, never changes history. |
| D3 | The **exercise catalog** is a static file in the backend, imported by the frontend at build time (WM-2). Workout documents store only its stable ids. | One source of truth, no seeding or migration, works offline, no extra request. Render builds only `backend/`, so the file lives there. |
| D4 | **Planned and actual values are separate fields** on each session set: `planned` (from the routine; absent for sets added during the workout) and `weightKg`, `reps`, `startedAt`, `endedAt` (what was done). | Comparing plan and performance stays possible; a correction never touches the plan. |
| D5 | **Every timer value is derived from stored timestamps.** Durations are never stored on sets; only start and end. | Survives refresh, app closure, offline use and suspension; no drift; no double counting (section 3). |
| D6 | **Personal records are calculated from history**, not stored separately. The session's per-exercise summary (calculated on completion) makes that cheap. | A separate record store goes stale when history entries are deleted. |
| D7 | **Bodyweight exercises** (`loadType: 'bodyweight'`): reps, plus *added* weight only. Body weight is never multiplied into volume (product owner, 25 Nov 2026). No estimated 1RM. | Body weight changes and isn't part of the logged set; multiplying it in would mix two measurements. |
| D8 | **Warm-up sets** count as done sets and as active time, but never toward reps, volume, records or the 1RM estimate (working-set figures). | Warm-ups aren't performance. |
| D9 | Every document carries `userId`; ownership is always part of the filter (`{ _id, userId }`), so another user's document looks like a missing one (404). Compound indexes start with `userId`. | Same convention as the rest of the API (architecture.md §8). |
| D10 | Weights in kg, 0–1000 in **0.25 kg steps**. | The smallest common plate pair; avoids float noise in sums. |

## 2. Collections

Common to all three: `timestamps: true` (`createdAt`, `updatedAt`), `strict: 'throw'` (unknown fields are an
error), validation messages never contain the submitted value. Names are normalised (NFC, trimmed, single
spaces), 1–60 characters, no control characters or lone surrogates. Notes: 0–300 characters, line breaks
allowed, no other control characters.

### `customexercises`

| Field | Type / rule |
|---|---|
| `userId` | ObjectId, required |
| `name` | name rules |
| `nameKey` | derived on every save: `name` compatibility-folded (NFKC) and lower-cased |
| `muscleGroup?` | `chest`, `back`, `shoulders`, `biceps`, `triceps`, `legs`, `abs`, `forearms` |
| `equipment?` | `barbell`, `dumbbell`, `cable`, `machine`, `smith-machine`, `ez-bar`, `kettlebell`, `band`, `bodyweight`, `other` |
| `loadType` | `external` or `bodyweight` |
| `loading` | `bilateral`, `paired` or `unilateral` (FIT-31, section 9); paired needs an external load and, if equipment is set, dumbbell, cable, kettlebell or band. May be changed later: history keeps the loading it was recorded with. |
| `revision` | whole number ≥ 0, default 0; incremented by every saved change (FIT-33) |

Deleting one removes it from the library only (routines keep their copied name; history is untouched).

**API (FIT-33, WM-4):** `GET`/`POST /api/users/me/custom-exercises`, `PATCH`/`DELETE /api/users/me/custom-exercises/:id`.

- **Responses:**
  - `GET` returns `{ exercises }`, sorted by name.
  - `POST` returns `201` with the exercise.
  - `PATCH` returns `200` with the exercise.
  - `DELETE` returns `204`.
  - An exercise is `id`, `name`, `muscleGroup?`, `equipment?`, `loadType`, `loading`, `revision`, `createdAt` and `updatedAt`. `userId` and `nameKey` are never returned.
- **Input:**
  - Only the editable fields are accepted; any other key is `400`.
  - Optional fields (`muscleGroup`, `equipment`) can be omitted or set to `null` (not set) on create. On update, omitted means unchanged and `null` clears the field.
  - Required fields can't be `null`.
  - An update must change at least one field (`400` otherwise) and carry the `revision` it is based on.
  - An update that sets the current values writes nothing and keeps the revision.
- **Loading combination:** checked on the result of an update (stored exercise plus changes), so changing one field can't make the others invalid.
- **Errors:**
  - `400 VALIDATION_FAILED` with per-field messages.
  - `404 CUSTOM_EXERCISE_NOT_FOUND`: also for another user's id or a malformed id.
  - `409 CUSTOM_EXERCISE_EXISTS`: the same name, case- and compatibility-insensitive (unique index, also under concurrent creates).
  - `409 CUSTOM_EXERCISE_LIMIT`: already 200.
  - `409 CUSTOM_EXERCISE_CONFLICT`: stale `revision`.
- **Concurrency:**
  - Creates and updates run in a transaction that first calls `lockAccountForWrite`. Concurrent writes for one user conflict on the user document and retry, so:
    - the limit is counted reliably (with 199 stored, exactly one of several concurrent creates succeeds)
    - two updates from the same revision can't both win, so there are no lost updates and no invalid loading combinations
    - nothing is written after an account deletion (`401`).
  - Delete needs no lock: it can't create data.
- **Saving:**
  - Updates load the document by `_id` and `userId` and call `save()`; query updates are never used.
  - A model validation error is `400` with a generic message per field.
  - A `GuardedWriteError` is a server bug (`500`).
- **Loading changes:** routines and history keep their copies; personal records restart under the new `recordKey`. The library UI must say so before saving (later UI task).

### `workoutroutines`

| Field | Type / rule |
|---|---|
| `userId`, `name` | as above |
| `exercises[]` | 1–30 items (see *Exercise snapshot*), each with `sets[]`: 1–20 planned sets |
| planned set | `setId`, `type` (`normal` or `warmup`), `reps?` (exact target, whole 1–100; FIT-49), `minReps` and `maxReps` (whole 1–100, `maxReps ≥ minReps`; for an exact set always `= reps`), `weightKg?` (target; absent or null = none). See *Planned sets: exact reps (FIT-49)*. |
| `revision` | whole number ≥ 0, default 0 |
| `lastPerformedAt?` | Date |

**API (FIT-34, WM-5):** under `/api/users/me/workout-routines`:
- `GET` returns `{ routines }`: `id`, `name`, `exerciseCount`, `revision`, `lastPerformedAt?` and `updatedAt`, most recently changed first.
- `POST` returns `201` with the routine.
- `GET /:id` returns the routine.
- `PUT /:id` replaces it in full and returns `200`.
- `DELETE /:id` returns `204`.
- `POST /:id/duplicate` returns `201` with the new routine.

`userId` is never returned. Clients never set `lastPerformedAt`; FIT-39 sets it.

- **Request:**
  - `name` and `exercises`, plus `revision` on `PUT`. Strict keys at every level.
  - Each item has only `itemId`, `source`, `exerciseId`, `restSeconds`, `notes?` and `sets`. Each set has `setId`, `type`, `weightKg?` (`null` means no target weight) and either `reps` (exact) or `minReps` and `maxReps` (a range, accepted for pre-FIT-49 data and cached clients). Both or neither is `400` on `…sets.N.reps`.
  - Client-sent exercise metadata (`name`, `muscleGroup`, `equipment`, `loadType`, `loading`) is `400`.
  - Field errors are keyed by path, e.g. `exercises.2.sets.0.reps`.
- **Metadata:** built by the server.
  - A new catalog item comes from the current catalog. An unknown id is `400`.
  - A new custom item comes from the user's own custom exercise, found by `_id` and `userId`. A foreign or unknown id is `400`.
  - An `itemId` already stored keeps its stored snapshot, even if the custom exercise was renamed or deleted since. Sending another exercise for it is `400` ("add it as a new item").
- **Replacing:** in a transaction that first calls `lockAccountForWrite`, the routine is loaded by `_id` and `userId`, the revision checked, the items applied, `revision` incremented and the document `save()`d.
  - A stale revision is `409 ROUTINE_REVISION_CONFLICT` with the current routine in `error.current`.
  - A replacement that changes nothing writes nothing and keeps the revision.
  - Routines stored without `revision` read as 0.
- **Create and duplicate:** in the same kind of transaction. The 50-routine limit is counted inside it (`409 ROUTINE_LIMIT`; concurrent creates can't pass it).
- **Duplicate:** a new, independent document: name "… (copy)" (shortened to fit 60 characters), fresh item and set ids, revision 0, no `lastPerformedAt`.
  - Catalog items are rebuilt from the current catalog. An exercise the catalog no longer has is `409 ROUTINE_EXERCISE_UNAVAILABLE` with the affected paths; items are never dropped.
  - Custom items are rebuilt from the current custom exercise, or keep the stored snapshot if it was deleted.
- **Errors:**
  - `404 ROUTINE_NOT_FOUND`: also for another user's id or a malformed id.
  - Model validation errors are `400 VALIDATION_FAILED` with friendly FIT-31 messages, and never echo values.
  - A `GuardedWriteError` is `500`.
- **Deleting** a routine never changes a session.
- **Payload:** the largest request (30 exercises, 150 sets, every string at its longest, each set with `reps` and the mirrored range as an upper bound for either shape) measures 59 KB raw and 92 KB with all non-ASCII `\u`-escaped, under the 100 KB limit (`tests/workout-sizes.test.ts`).

### Planned sets: exact reps (FIT-49)

A planned set targets an exact number of reps. Sets planned as a range before FIT-49 are kept as they are:
they are never converted, and the editor shows them as "Planned as 8–12 reps" until the user types exact
reps for that set. FIT-49 is the **expand** phase of an expand/contract change:

- **Storage:** an exact set stores `reps` and mirrors it into `minReps = maxReps = reps` (the model refuses a
  mismatch). A pre-FIT-49 set stores only `minReps`/`maxReps`. The session `planned` target (FIT-39–41) uses
  the same shape, so a workout started from either kind of set keeps its target.
- **Responses:** `reps` when exact, and `minReps`/`maxReps` always, so a cached pre-FIT-49 app can read every set.
- **Requests:** exact `{ reps }` or a range `{ minReps, maxReps }`. A range equal to the stored exact set's reps
  (same `setId`) stays exact: that is a cached old app sending the mirror back unchanged. Any other range is
  stored as a range. A no-op save keeps the revision.
- **Editor:** a new exercise starts with one normal set of 10 reps and no weight. "Add set" copies the previous
  set's type, weight and reps when that set has valid exact reps, otherwise it uses the defaults.

**Deployment and rollback**

| Situation | Result |
|---|---|
| Backend released first (step 1 below) | Old cached apps read the mirror and save ranges; exact sets stay exact. |
| New app on the old backend (deploy window) | Exact-only requests are `400`; nothing is written. Retrying after the backend is live works. |
| Backend rolled back | Stored exact sets have a valid range, so the previous release reads and validates them (tested against its schema) and shows N–N. If it saves them, `reps` is dropped but the equal range is kept: no data loss; after roll-forward they show as N–N ranges, never converted automatically. |
| Frontend rolled back | It is a pre-FIT-49 app: it reads the mirror and saves ranges, as above. |

Because a merge to `main` deploys both sides at once and Cloudflare usually finishes before Render, release in two
steps: first the backend (models, validation, service), verified on production (`GET` responses include `reps`
for a newly saved set and an old range still reads unchanged); then the frontend. The frontend change alone is
not safe to release before the backend. The **contract** phase (a separate task, once no pre-FIT-49 app is in use and ranges have been
reviewed) can stop accepting ranges in requests and stop writing the mirror; it must not drop stored ranges.

**Exercise snapshot** (routine items and session exercises): `itemId`, `source` (`catalog` or `custom`),
`exerciseId` (catalog: `<group>.<slug>`, ≤ 80 characters; custom: an ObjectId), `name` (copied when added),
`muscleGroup?`, `equipment?`, `loadType`, `loading` (FIT-31: required; see section 9 for the rules that keep it
trusted and fixed), `restSeconds` (0–600 in 5 s steps), `notes?`.

### `workoutsessions`

| Field | Type / rule |
|---|---|
| `userId` | ObjectId, required |
| `routineId` | ObjectId or null (the routine may since have been deleted; null for an empty workout) |
| `routineName` | copied at the start |
| `status` | `active` or `completed`. Cancelling an active workout deletes it. |
| `startKey` | 16–64 of `[A-Za-z0-9_-]`, generated by the client once per "Start Workout" press |
| `revision` | whole number ≥ 0 |
| `startedAt` | Date |
| `finishedAt` | Date; required when completed, absent while active |
| `timeZone` | IANA zone of the device at the start (checked with `Intl`) |
| `localStartDate` | `YYYY-MM-DD`: the start's calendar day in `timeZone`, **derived on every save** |
| `exercises[]` | 0–30 exercise snapshots plus `exerciseKey` (derived: `catalog:<id>` or `custom:<id>`), `sets[]` (0–20) and `summary?` |
| session set | `setId`, `type`, `planned?` (`reps?`, `minReps`, `maxReps`, `weightKg?`: the routine set's target, same rules as a planned set), `weightKg?` (actual; added weight for bodyweight), `reps?` (whole 0–100; required once done), `startedAt?`, `endedAt?`, `restTargetSeconds?`, `corrected` (weight, reps, type or times changed after recording, or recorded while editing a finished workout, FIT-52) |
| `restTimer?` | the current rest countdown: `afterSetId`, `startedAt` (= that set's `endedAt`), `targetSeconds`, `adjustSeconds` (−600 to 1800 in 5 s steps), `pausedAt?`, `pausedMs`, `dismissedAt?`. Must be cleared on completion. |
| `summary?` | calculated on completion (section 4); cleared while active |

**Ids:** `itemId` and `setId` are client-generated (`[A-Za-z0-9_-]{1,36}`, e.g. UUIDs, so sets created
offline have ids) and must be unique within their document.

**Limits:** 30 exercises, 20 sets per exercise, and **150 sets per routine or workout in total**; 200 custom
exercises and 50 routines per user (the per-user counts are enforced by the services in WM-4 and WM-5).

## 3. Timers and the time split

A set is **timed** (`startedAt` and `endedAt`), **untimed** (`endedAt` only: logged without the set timer),
**running** (`startedAt` only) or **not done** (neither).

| Timer | State and transitions | Value |
|---|---|---|
| Workout | runs from `startedAt` to `finishedAt`; can't be paused | `(finishedAt ?? now) − startedAt` |
| Set | not done → *Start Set* → running → *Finish Set* → done (or not done → *Log without timer* → done, untimed). Start Set is refused while another set runs. | `endedAt − startedAt`; unknown for untimed sets |
| Rest countdown | none → (set finished) counting ⇄ paused → expired or dismissed (skip, or the next set started). ±time adjusts `adjustSeconds`. | remaining = `target + adjust − (now − startedAt − pausedMs − currentPause)` |

**Timeline rules** (`timelineProblems`, checked on every save; the endpoints in WM-10 report them as 400):

1. Every timestamp lies within `[startedAt, server now + 2 min]`; `finishedAt` too, and it is at or after every set's end.
2. A set's end is never before its start; a set lasts at most 60 minutes; a workout at most 12 hours.
3. Sets never overlap, across all exercises. A running set must be the latest; there is at most one. An untimed
   set's end can't fall inside a timed set.
4. A done set has `reps`. A completed workout has no running set and no rest countdown.
5. The rest countdown follows a done set and starts at its end; its pause and dismissal lie after that.

**Time split** (`summarizeSession`): walking the done sets in time order, the workout duration splits exactly into

- **active set time:** the timed set intervals;
- **rest:** from a set's end to the start of the next set *of the same exercise*;
- **transition:** before the first set, between exercises (also interleaved ones: A, B, A) and after the last set;
- **unattributed:** the time leading up to an untimed set, whose start is unknown. It is reported as unknown,
  never as set time (0 s or otherwise), rest or transition.

`active + rest + transition + unattributed = duration`, always (tested with 300 random timelines). The rest
countdown's pause, skip and adjustments change only the countdown; recorded rest comes from set timestamps, so
nothing is counted twice. Set duration never counts toward a record or "better performance".

## 4. Summaries

Calculated by the schema on every save of a completed session (any submitted summary is overwritten, so it can't
disagree with the sets) and cleared while active.

- **Workout:** `durationMs`, `activeSetMs`, `restMs`, `transitionMs`, `unattributedMs`, `completedSets` (working),
  `warmupSets`, `totalReps` (Σ of the exercises' `totalReps`), `volumeKg` (Σ of the exercises' volume), `untimedSets`.
- **Per exercise:** `completedSets`, `warmupSets`, `reps` (as entered: performed, per arm or per side), `totalReps`
  (reps × total-reps factor), `volumeKg` (Σ weight × reps × volume factor where a weight was recorded),
  `maxWeightKg` (entered weight, working sets with ≥ 1 rep), `maxReps` (as entered), `bestE1rmKg` (Epley from the
  entered weight, 1–12 reps, external load only; always labelled an estimate), `activeSetMs`, `restMs`, `untimedSets`.
- Only working (`normal`) sets count for reps, volume, max weight, max reps and the 1RM estimate. The factors come
  from the exercise's stored `loading` (section 9). FIT-31 renamed the workout's `reps` to `totalReps`.

## 5. Indexes and constraints

| Collection | Index | Purpose |
|---|---|---|
| customexercises | unique `{ userId, nameKey }` (`unique_name_per_user`) | one name per user, case-insensitive, even under concurrent creates; listing by name |
| workoutroutines | `{ userId, updatedAt: -1 }` | "my routines, recently changed first" |
| workoutsessions | unique `{ userId }`, partial `status: 'active'` (`one_active_session_per_user`) | **at most one active workout per user, enforced by the database** (20 racing starts → 1 created, tested; also for writes outside Mongoose) |
| workoutsessions | unique `{ userId, startKey }` (`unique_start_key_per_user`) | start idempotency: a repeated start (retry, double tap, offline replay) can't create a second session, for any status |
| workoutsessions | `{ userId, status, localStartDate: -1, startedAt: -1 }` (`history_by_local_date`) | history newest first without an in-memory sort; weekly analytics by local date |
| workoutsessions | `{ userId, exercises.exerciseKey, localStartDate: -1 }`, partial `status: 'completed'` (`completed_by_exercise`) | previous performance, records and progress per exercise |

Indexes are created at start-up (`createIndexes`, as for the existing collections; `autoIndex` is off in production).

**Revisions (optimistic concurrency):** routines and sessions carry `revision`. A write is conditional on the
revision the client last saw: `updateOne({ _id, userId, revision }, { …, $inc: { revision: 1 } })`. `modifiedCount
0` means another device saved first (409 with the current document, WM-5/WM-10). Tested at model level.
Writes that change `exercises` (routine `PUT` and duplicate, FIT-34) instead load the document by `_id`, `userId` and
revision and `save()` it inside a `lockAccountForWrite` transaction (FIT-31); concurrent writers conflict and retry.

## 6. Account deletion and concurrent writes

`deleteAccount` removes the user's custom exercises, routines and sessions (active and completed) in the same
transaction as the user, profile, weight history and login sessions.

A request authenticated just before the deletion could still *create* a workout document after the deletion's
`deleteMany` ran. Updates are harmless (they match nothing afterwards); creates would leave orphans. Therefore
every transaction that **creates** user-owned workout data must first call `lockAccountForWrite(userId,
session)`, which increments an internal counter on the user document (`users.writeGuard`, `select: false`, never
returned; written with `timestamps: false`, so the account's `updatedAt` doesn't change). The deletion deletes that same document, so the two transactions conflict and MongoDB commits only one:

- deletion first → the guard finds no user → 401, nothing is created;
- the write first → the deletion gets a write conflict, retries after the write commits (Mongoose's
  `connection.transaction()` retries transient errors) and deletes the new document too.

Both orders are tested; with a read-only check instead of the counter the test fails (the deletion commits around
the open write).

## 7. Measured sizes

Worst case (every string at its maximum length in 3-byte UTF-8 characters, every number at its longest, 30
exercises × 5 sets = 150 sets; `tests/workout-sizes.test.ts`). Updated in FIT-31 for `loading` and `totalReps`.
New catalog items must now exist in the catalog, so the test stores the longest real catalog id (36 characters) and
adds the bytes the longest valid values would cost: an 80-character id (the FIT-30 maximum, in `exerciseId` and
`exerciseKey`), load type `bodyweight`, loading `unilateral`, and every summary number at its longest JSON form. The
completed session has only working sets (every summary field filled, a 1RM estimate per exercise), and sets carry
`corrected: false` (one byte longer than `true`). The figures below include that slack:

| What | Bytes |
|---|---|
| Routine save request (JSON) | 58 688 |
| Routine stored (BSON) | 60 180 |
| Active session autosave request (JSON: `revision`, `exercises`, `restTimer`) | 82 568 |
| Active session stored (BSON) | 80 546 |
| Completed session response (JSON, with summaries) | 92 686 |
| Completed session stored (BSON) | 86 387 |
| Limits | JSON body 102 400 (`100kb`); `fetch` keepalive 65 536 (all in-flight keepalive bodies together); BSON document 16 MiB |

The 150-set total and 300-character notes keep the largest autosave under the 100 KB body limit with ~20 KB to spare
(30 × 500-character notes would have left under 3 KB). Typical sessions (6 exercises × 4 sets) are a few KB.

**Unicode and JSON escaping.** Lengths are counted in UTF-16 code units, as `String.prototype.length` does. An
exhaustive test over every code unit the rules allow confirms that `JSON.stringify` (what the app's API client and
every browser produce) never spends more than **3 bytes per counted character**: `"`, `\` and line breaks are escaped
to 2 bytes, characters outside the Basic Multilingual Plane take 4 bytes for 2 code units, control characters and
lone surrogates are rejected. The measurements above therefore are the true maximum for those clients. JSON that
writes every non-ASCII character as a `\uXXXX` escape is also valid but up to twice as large (worst case: routine
91 268 B, autosave 114 968 B); such a request above 100 KB is rejected whole with 413, never truncated. The app's own
client never escapes this way.

**Keepalive limitation (for WM-11):** browsers reject a `fetch(…, { keepalive: true })` whose body, together with
other in-flight keepalive requests, exceeds 64 KiB, and the worst-case autosave (82.6 KB) exceeds it. The
autosave that runs when the app goes to the background must therefore not depend on keepalive for a full
session: send keepalive only when the body is under the limit, and always keep the unsent state on the device
until the server confirms it. A keepalive request can also simply be dropped by the browser.

## 7a. Workout sessions API and the active workout (FIT-39–41)

### API (`/api/users/me/workout-sessions`, FIT-39)

| Endpoint | Behaviour |
|---|---|
| `POST` | Body `{ routineId \| null, startKey, clientStartedAt, timeZone }`. `201` with `{ session, context, serverNow }`; the same `startKey` returns the same workout (`200`). Another active workout: `409 ACTIVE_SESSION_EXISTS` with it in `error.current`. A routine exercise the catalog no longer has: `409 ROUTINE_EXERCISE_UNAVAILABLE`. |
| `GET /active` | `{ session, context, serverNow }`, or `204`. |
| `GET /exercise-context?keys=` | Previous performance and records for up to 30 exercise keys (exercises added during a workout). |
| `GET /:id` | Any of the user's workouts. |
| `PUT /:id` | Autosave `{ revision, exercises, restTimer }` → `{ revision, updatedAt, serverNow }`. Stale revision: `409 SESSION_REVISION_CONFLICT` with the server copy; finished: `409 SESSION_COMPLETED`. A save without changes keeps the revision. |
| `PUT /:id?status=completed` | Edits a finished workout (FIT-52): `{ revision, exercises }` (strict, no `restTimer`) → `{ session, context, serverNow }` with recalculated summaries. Active workout: `409 SESSION_NOT_COMPLETED`; stale revision: `409 SESSION_REVISION_CONFLICT`; any other `status` value: `400`. Start, finish, status, time zone, routine and the routine's `lastPerformedAt` never change. No change keeps the revision. |
| `POST /:id/complete` | `{ revision, finishedAt }` → `{ session, context, serverNow }` with the server-calculated summaries. Completing again returns the completed workout. |
| `DELETE /:id` | Discards the active workout (`204`); again `404`; a finished workout `409 SESSION_COMPLETED`. |

- **Ownership:** every query includes `userId`; another user's workout is `404`, never changed.
- **Writes** run in a `lockAccountForWrite` transaction, load by `_id` and `userId`, check the revision and `save()`.
  Concurrent writers conflict and retry, so a stale revision is always detected. One active workout per user and
  start idempotency rest on the unique indexes (20 simultaneous starts → 1 workout; repeated keys → the same one).
- **Start** copies the routine into a new document with fresh item and set ids: catalog metadata from the current
  catalog, custom metadata from the current custom exercise (or the routine's copy once deleted), and each set's
  target as `planned` (exact `reps` with its FIT-49 mirror, or the pre-FIT-49 range unchanged). The routine is never
  changed; completing records only its `lastPerformedAt` (query update of that field alone, `timestamps: false`, no
  revision change).
- **Start time:** the client's `clientStartedAt` when within 2 minutes of the server's clock, else the server's time.
- **Autosave rules:** metadata, `planned`, `corrected` and summaries are never accepted from the client (`400`
  unknown field). Items keep their stored exercise by `itemId` (another exercise under a stored `itemId` is `400`);
  new items get server-built metadata. `planned` follows its `setId`. A running set's start can only be cleared
  (cancel). Changing a recorded set's weight, reps, type or times sets `corrected` (FIT-52); corrected times must
  still meet the timeline rules (section 3), which are checked on the whole workout before saving and reported per
  field as `400` (nothing is saved). The same rules apply to editing a finished workout, inside its start and finish;
  a set recorded there is stored untimed at the finish and marked `corrected`.
- **Limits:** 60 writes a minute per user (`DEFAULT_SESSION_WRITE_LIMIT`); reads are not limited by it.
- **Context:** for each exercise, the latest completed workout's done sets and the records over the whole history
  (`personalRecords`, by load type and loading).

### Active workout (FIT-40)

- **Device copy first:** the working copy is the API's own session shape, stored in `localStorage` under
  `fitness-ai:workout:v1:<userId>` (`session-store.ts`) with `dirty`, `changeId`, a queued `finishing` or
  `discarding`, the context and the clock offset. It is the one deliberate exception to "preferences only" in
  `utils/storage.ts`: it exists only while a workout is in progress or unsent, and is removed on finish, discard and
  its own user's sign-out ("sign out everywhere" and account deletion too). Another account signing in or out on the
  same browser never touches it (FIT-51, `docs/session-expiry.md`).
- **Sync (`workout-sync.ts`):** about 2 s after the last change, at once after a finished set, and when the app goes
  to the background; one request at a time and at most one a second. Nothing is dropped until the server confirms
  it: network errors, timeouts, 5xx, 429 (Retry-After) and 401 keep the data and retry with backoff (2–30 s, at once
  when back online or visible). A 401 also makes the app check the session (FIT-51): it shows the login page, and
  the same user's changes are sent after signing in again. A `SESSION_NOT_FOUND` removes the copy only once
  `GET /auth/me` confirms the same user (the cookie is shared by every tab). Sending starts only once the provider
  is mounted (`start()`), never from a render React discards. A refused save (`400`) keeps the data and shows the reason. A revision conflict asks
  which version to keep, unless both copies have the same content (another tab saved it). Finishing and discarding
  are queued, so both work offline; a lost answer is repeated safely.
- **Keepalive:** the background save uses `fetch` keepalive only when the body is at most 60 000 bytes (browsers
  refuse more than 64 KiB in flight). The largest autosave the app can send measures **60 308 B** (no metadata,
  150 done sets, longest notes and values; `tests/workout-sessions.test.ts`): under the 64 KiB browser limit but
  just over the app's 60 000-byte margin. Typical workouts are a few KB, so the background save is almost always
  keepalive; a body over the margin is sent as a normal request and stays on the device until confirmed.
- **Reconcile:** on start-up the stored copy is compared with `GET /active`: unsent local changes win until the
  server refuses them; a workout finished or discarded elsewhere ends here too.
- **Offline reopen:** when the session can't be verified (app reopened offline), the app's pages stay hidden, but the
  "can't reach" screen offers to continue the workout stored on this device; it syncs once the server answers. Only
  for the user the server last confirmed, within 12 hours and before the session's own end (FIT-51,
  `session-lease.ts`); otherwise the copy is locked: kept, nothing about it shown.
- **Two tabs** share the stored copy (`storage` events); both may save, and equal content never asks the user.
- **Screens:** Start Workout on routine cards; the "Workout in progress · Resume" banner on every other screen; the
  guided flow (Start Set → Finish Set → rest → next set; Log without timer; correct a recorded set; add, remove and
  change sets; add, reorder, replace and remove exercises; notes); previous performance and records; an exercise
  summary after its last set (records marked provisional until synced); Finish and Discard with confirmation; the
  workout summary. The next set is pre-filled once from the plan, else last time's same set, else the previous set.

### Timers (FIT-41)

Pure functions in `timers.ts` over stored timestamps and `now = Date.now() + clock offset` (section 3's state
tables). The screen redraws every second and at once on returning to the foreground; nothing depends on a running
interval, so the values are right after a refresh, a locked screen or a suspended tab. The clock offset is measured
from `serverNow` on every response, but only from round trips under 5 s (a suspended tab or a clock jump during a
request would skew it). The rest alert (tone via Web Audio, unlocked on the first tap; vibration only where
`navigator.vibrate` exists) plays only when the countdown runs out while the app is visible; nothing is promised in
the background.

### Compatibility and release

- The API is new; no existing contract changes. The session `planned` target accepts both FIT-49 shapes.
- The frontend's Start button and Resume banner need the sessions API: release the backend first and verify it
  (`GET /active` answers `204`), then the frontend.
- Rolling the backend back removes the endpoints. A frontend still open keeps its workout on the device and keeps
  retrying: only the API's own `SESSION_NOT_FOUND` ends a workout, a generic `404` (missing route) never does. Roll
  the frontend back first (or with the backend) so no new workouts start; workouts already stored on the server stay
  in the database (the previous release ignores the collection's new documents).

## 7b. History, progress and weekly analytics (FIT-42–44)

### API (all `GET` unless noted; every query includes `userId`; read-only except the delete)

| Endpoint | Behaviour |
|---|---|
| `GET /workout-sessions?status=completed&limit=&before=` | Completed workouts, newest first by local date, start and id (`history_by_local_date` index), `limit` 1–50 (default 20). `{ sessions: [{ id, routineId, routineName, startedAt, finishedAt, timeZone, localStartDate, exerciseCount, summary }], nextCursor }`. The cursor is opaque (base64url of the last row's sort key); an invalid one is `400`. Only the listed fields are read (projection). |
| `DELETE /workout-sessions/:id?status=completed` | Deletes a finished workout (`204`); an active one `409 SESSION_ACTIVE`; missing or another user's `404`. In a `lockAccountForWrite` transaction it also recalculates the routine's `lastPerformedAt` from the latest remaining completed workout (or removes it). `DELETE` without the query is unchanged: it only discards the active workout (old clients can't delete history by accident). |
| `GET /exercise-progress/:exerciseKey?limit=` | `{ exerciseKey, name, series, previous }`: one series per `recordKey` (exercise + load type + loading, never joined), each with its records over the whole history, `totalPoints`, and its newest points (default 20, at most 200; oldest first) with the record flags they set. `previous` is the same as the session context. |
| `GET /exercise-progress/:exerciseKey/weekly?range=&timeZone=` | Per series, one row per week of the range: `null` for a week without the exercise (a gap, never 0). |
| `GET /personal-records` | Records of every exercise and convention, latest first. |
| `GET /workout-analytics/weekly?range=4\|8\|12\|all&timeZone=` | One row per week: workouts, total and average duration (`null` without workouts), working and warm-up sets, total reps, volume, set, rest, transition and unattributed time, untimed sets; the current week has `partial: true`. |
| `GET /exercise-comparison/options` | Routines (current, deleted, and "Without a routine") with the exercises done or planned in them, most recent first (FIT-55, `docs/exercise-progress.md`). |
| `GET /exercise-comparison?routineId=&exerciseKey=&workouts=2\|3\|6` | One exercise across the routine's latest completed workouts: sets, metrics, changes vs the previous workout, record flags over the whole history, strength change (FIT-55). |

- **Weeks** run Monday–Sunday on each workout's own `localStartDate` (the date where it was done), so DST and later
  travel never move a workout. `timeZone` (IANA, validated) only decides which week is "now". `all` starts at the
  week of the first workout and is never truncated.
- **Numbers:** from the stored summaries (section 4), so warm-ups are excluded and the loading factors apply. Counts
  are true zeros; anything without data is `null`. The first workout of a series sets no record flags (nothing to
  beat). Bodyweight without added load has no weight, volume or 1RM record. A new convention starts a new series.
- **Deletion consistency:** records, progress and analytics are computed on read from the remaining workouts, so a
  delete is reflected at once; the only stored derived value (`lastPerformedAt`) is recalculated in the same
  transaction. Snapshots (names, conventions) are never rewritten when an exercise or routine is renamed or deleted.
- **Cost:** history pages are an indexed range read; progress and records are one aggregation over the user's
  completed workouts (`completed_by_exercise` index), which stays small per user (hundreds of workouts).

### Screens

- **Workouts → History** (`HistoryList`): cards with name, date and time where the workout was done, duration,
  exercises, sets, total reps and volume; "Show older workouts" loads the next page; loading, empty and error states.
- **Workout details** (`/workouts/history/:id`, lazy): totals with unattributed time apart; every set's actual
  weight × reps, warm-up and Corrected marks, set time or "Untimed", rest before the set (`restBeforeSets`, the
  server's rule); notes; a link to the exercise's progress; delete with confirmation, then back to History with a
  message.
- **Progress** (`/progress`, lazy): period 4/8/12 weeks or All time and the exercise are kept in the URL. This week
  "so far" against all of last week; a weekly bar chart (dashed bar: current week) with a data table; per exercise the
  records (estimated 1RM labelled as an estimate), a weekly trend (gaps for missing weeks, rings for new records), the
  last time's sets and recent workouts; the list of all records. Charts are SVG (`TrendChart`, the `WeightChart`
  pattern): `role="img"` with a text description and a "Show data" table, no chart library.
- **Progress tabs (FIT-54)**: "Exercise progress" (default; one exercise of a routine workout by workout, see
  `docs/exercise-progress.md`) and "Overview" (`?tab=overview`, the content above).

### Sign-out with an unsaved workout (FIT-39–41 stabilisation)

`AuthProvider` asks the guards in `utils/sign-out-guard.ts` before signing out (the app layer can't import the
workout feature). With changes, a finish or a discard not yet confirmed, `ActiveWorkoutProvider` asks: **Stay signed
in**, **Discard and sign out**, or **Save and sign out** (`syncNow`, at most 15 s; it answers at once when offline,
on a conflict or an error, and the dialog then explains and keeps the choice open). A cancelled sign-out throws
`SignOutCancelledError`, which the callers ignore.

### Compatibility and release

- All endpoints are additive; `DELETE` without a query keeps its meaning. Records gained `maxVolumeKg` and
  `maxTotalReps`; older clients ignore them.
- Release the backend first and verify `GET /workout-sessions?status=completed` and `/workout-analytics/weekly`
  answer `200`, then the frontend. A frontend released first shows the History and Progress error states (with Retry)
  until the backend is there; nothing is lost. Rolling back: frontend first, then backend.

## 7c. Release readiness (FIT-45)

- **Exercise progress payload:** `GET /exercise-progress/:key?limit=` returns each series' newest points (default 20,
  1–200) with `totalPoints`; records and record flags are still computed over the whole history. Measured on a 4-year
  history (1,040 workouts of one exercise): 340 KB before, 7 KB after. The weekly endpoint carries long-range trends.
- **Volume display:** a workout, week or exercise without loaded sets shows volume as "—", never "0 kg"
  (`formatVolume`); added-weight volume on bodyweight exercises is shown as is. The API still returns `0`.
- **Tailwind sources (FIT-26):** `src/styles/index.css` scans only `src/` and `index.html` (`source(none)` plus `@source`),
  so backend, docs, e2e and worker changes never change the frontend build. The only CSS removed were `lowercase`,
  `resize`, `transform`, `transition` and five `@property` rules, generated from words in backend and docs files
  and used nowhere in the app.
- **Security, performance and release:** see `docs/workout-release-qa-report.md` (audit matrix, measurements, release
  order, production verification and rollback for every unpublished milestone).

## 8. Requirements recorded for later tasks

| Task | Requirement |
|---|---|
| WM-2 (FIT-31) | Done in section 9: `illustration` is `{ src, license, author } \| null`, null for every exercise in this release; sessions never copy images. |
| WM-4 (FIT-33) | `loading` is accepted and validated on create and update (paired needs an external load and dumbbell, cable, kettlebell or band). Updates load the document and `save()` it (query updates of `loading`, `loadType`, `equipment` are refused by the model). Changing loading or load type never changes routines or history; records restart under the new convention (the UI says so). |
| WM-4 (FIT-33), WM-5 (FIT-34), WM-10 (FIT-39) | Exercise metadata is never taken from the client: a request names an item by `itemId`, `source` and `exerciseId` (plus rest, notes and sets); the server builds the identity with `catalogExerciseIdentity(id)` or `customExerciseIdentity(doc)` from the user's own custom exercise (found by `_id` and `userId`). Client-sent `name`, `muscleGroup`, `equipment`, `loadType` or `loading` are rejected with 400. An existing `itemId` keeps its exercise: a different exercise needs a new `itemId`. |
| WM-5 (FIT-34), WM-10 (FIT-39) | Every write that changes exercises (routine PUT and duplicate, session start, autosave, complete) loads the document by `_id`, `userId` and `revision`, applies the change, increments `revision` and calls `save()` inside the transaction with `lockAccountForWrite`; never `updateOne`/`replaceOne`/`bulkWrite`/`insertMany` (the models refuse them for `exercises` and `summary`) and never `Model.collection`. Model validation errors ("cannot change once recorded", "must be the catalog's loading", "is not in the exercise catalog") map to 400 `VALIDATION_FAILED`; a `GuardedWriteError` is a server bug (500) and must be covered by tests. Duplicating a routine and starting a session create new documents: catalog items are rebuilt from the current catalog, custom items from the current custom exercise when it still exists (otherwise the stored snapshot). |
| WM-14 (FIT-43), WM-16 (FIT-44) | Records use `personalRecords` (`workouts/records.ts`), grouped by `recordKey` (exercise, load type, loading), values as entered: paired max weight is per dumbbell, unilateral per side, bodyweight is added weight; no 1RM estimate for bodyweight. Rep labels follow section 9 ("reps per arm", "reps per side", "total reps (both sides)", and the workout total's note); paired `totalReps` is never shown as a number of movements. Volume uses the stored loading factor. |
| Future (FIT-46, outside the first workout release) | Independent left/right repetitions and weights for unilateral exercises. |
| WM-4 (FIT-33), WM-5 (FIT-34), WM-10 (FIT-39) | Creates run in a transaction with `lockAccountForWrite`; per-user counts (200 / 50) checked inside it; writes conditional on `revision`; duplicate-key errors mapped to 409 (`ACTIVE_SESSION_EXISTS`, start key → return the existing session). |
| WM-11 (FIT-40) | Done (section 7a): offline completion drafts and unsent changes stay on the device until the server confirms them; keepalive only below 64 KiB. |
| WM-16 (FIT-44) | "All time" covers the whole history: never truncate silently. If a range ever has to be limited, the label must say so ("since <date>"). |
| WM-15 (FIT-45) | Done (FIT-26, section 7c): Tailwind scans only `src/` and `index.html`, so a backend-only release leaves the frontend build byte-identical. |

## 9. Exercise catalog (FIT-31, WM-2)

Code: `backend/src/workouts/exercise-catalog-data.ts` (the data: 80 entries, no imports, so the frontend can
import the same file), `backend/src/workouts/vocabulary.ts` (the shared lists: muscle groups, the 23
muscles, equipment, load types, loading modes; no imports, re-exported unchanged by `rules.ts` and
`exercise-catalog.ts`; FIT-32) and `backend/src/workouts/exercise-catalog.ts` (types, validation, lookups, search,
statistics). Loading rules: `backend/src/workouts/rules.ts`; trusted item metadata: `exercise-snapshot.ts`; records:
`records.ts`. Tests: `backend/tests/exercise-catalog.test.ts`, `exercise-catalog-compat.test.ts`, `workout-loading.test.ts`.

- **Entries:** `id` (`<group>.<slug>`, the unchanged FIT-30 rule, ≤ 80 characters; permanent), `name` (≤ 60),
  `group`, `primaryMuscles` (1–2) and `secondaryMuscles` (0–4) from a fixed list of 23 muscles, `equipment`,
  `loadType`, `loading`, `instructions` (≤ 200 characters, no fixed depths), lower-case `aliases` (≤ 5),
  `illustration` (null).
- **Validation:** checked by the typecheck against the FIT-30 vocabulary and again when the module loads; any
  problem stops the server. Ids, names and aliases are unique after normalisation (case, accents, punctuation);
  exactly 10 exercises per group; bodyweight load type only with `bodyweight` or `other` equipment.
- **Stable ids:** a test lists every shipped id; removing or renaming one fails it.
- **Scope:** no assisted, timed or distance exercises in this release.

**Weight, repetitions and volume (`loading`, FIT-31 schema extension of FIT-30).** Stored on every routine item
and session exercise and on custom exercises. The set records what the trainee enters; the convention says what
it means (`loadingConvention` in `workouts/rules.ts`):

| `loading` | Used for | Weight entered | Reps entered | Volume | Total reps |
|---|---|---|---|---|---|
| `bilateral` | barbell, EZ-bar, machine, one cable attachment, **one dumbbell held in both hands**, bodyweight | total load (bodyweight: total added load) | performed | weight × reps | reps |
| `paired` | one dumbbell or cable handle in each hand, together or alternating | one dumbbell (one stack) | per arm | weight × reps × 2 | reps |
| `unilateral` | one side at a time, both sides in the set | the working side's load; **bodyweight: the total added load held (e.g. both dumbbells together)**, since it moves with every repetition of either leg | per side | weight × reps × 2 | reps × 2 |

- The factor is applied once, in the summary only; entered weight and reps are never doubled.
- Max weight, max reps and the estimated 1RM use the entered values (per dumbbell, per side). No 1RM estimate for
  bodyweight exercises. Body mass never counts; bodyweight volume is added weight only.
- `reps` is reported as entered (per arm or per side) and `totalReps` separately; the workout reports `totalReps`.
- **`totalReps` by mode:** bilateral = reps performed; paired = reps per arm, whether the arms move together or
  alternate (the app does not record which, so 10 alternating curls with each arm count as 10, not 20); unilateral
  = reps per side × 2. **Labels (all analytics and summary screens):** show `reps` as "reps", "reps per arm"
  (paired) or "reps per side" (unilateral) by the item's loading; show `totalReps` for a unilateral exercise as
  "total reps (both sides)"; label the workout's `totalReps` "total reps" with the note "paired exercises count
  reps per arm; one-sided exercises count both sides". Never present paired `totalReps` as the number of movements.
- Paired needs an external load and paired equipment (dumbbell, cable, kettlebell, band). A single dumbbell held in
  both hands (Seated Dumbbell Overhead Extension) is `bilateral`.
- **Limitation of this release:** both sides are assumed to do the same reps with the same weight. Independent
  left/right tracking is FIT-46.

**Trust and history.**
- Catalog items: when an item is added (new in the document), it must exist in the catalog and its `loading` and
  `loadType` must equal the catalog's, whatever the client sent (`exerciseMetadataProblems`). The endpoints copy
  them from the catalog anyway; the model check is defence in depth.
- Custom items: `loading` must be valid for the load type and equipment. The endpoints copy it from the user's
  stored custom exercise.
- **Stored snapshots are immutable by `itemId`.** After a routine or session is loaded (`init`) or saved, the model
  remembers each stored item's identity: `source`, `exerciseId`, `name`, `muscleGroup`, `equipment`, `loadType`,
  `loading`. A save that changes any of them for a stored `itemId` is rejected ("cannot change once recorded"),
  however the array was changed: edited in place, replaced, reordered, or the item removed and an item with the same
  `itemId` added. Rest, notes and sets stay editable. Another exercise needs a new item (new `itemId`). Once an item
  removal is saved, its `itemId` no longer exists and may name a new item, checked as new.
- Stored items are never re-checked against the current catalog, so they stay valid after future catalog changes
  (even if an exercise were no longer listed). Summaries are recalculated on every save of a completed session from
  the stored convention.
- **Query writes can't bypass this** (`models/workout-write-guard.ts`): query updates that touch `exercises` or
  `summary` (sessions), `exercises` (routines) or `loading`/`loadType`/`equipment` (custom exercises) are refused,
  including pipeline updates and `$rename`; `replaceOne`/`findOneAndReplace`, `bulkWrite` (except deletes) and
  `insertMany` are refused on these models. Query updates of other fields (e.g. a revision-checked rename) and
  deletes stay allowed. Raw driver access (`Model.collection`) is outside Mongoose and must not be used by services.
- Records (`personalRecords`) compare only entries with the same `recordKey` = exercise key + load type + loading,
  so changing a custom exercise from paired to bilateral starts new records instead of comparing a per-dumbbell
  weight with a total one.

**Migration.** None needed. Production runs `origin/main` (`ad56e94`), which has no workout collections or code;
the FIT-30 models (`2094b39`) have never been pushed or deployed, so no stored document lacks `loading` and no stored
summary has the old `reps` field.

**Frontend (FIT-32).** The browser imports only `vocabulary.ts` and `exercise-catalog-data.ts`, through the
`@catalog` alias, in `src/constants/exercise-catalog.ts` (eslint and a unit test enforce it), so the catalog has
one source and no backend runtime code reaches the bundle. The muscle diagrams are in `src/components/muscle-map/`
(artwork: `docs/asset-licenses.md`).

