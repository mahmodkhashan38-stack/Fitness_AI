# Workout Management — data architecture (FIT-30, WM-1)

Status: **implemented** (data foundation only: models, indexes, rules, account deletion). No endpoints, catalog
content or screens yet; those follow in the tasks listed at the end. Epic: FIT-29.

Code: `backend/src/workouts/rules.ts` (vocabulary, limits, value rules), `backend/src/workouts/timeline.ts`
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

Deleting one removes it from the library only (routines keep their copied name; history is untouched).

### `workoutroutines`

| Field | Type / rule |
|---|---|
| `userId`, `name` | as above |
| `exercises[]` | 1–30 items (see *Exercise snapshot*), each with `sets[]`: 1–20 planned sets |
| planned set | `setId`, `type` (`normal` or `warmup`), `minReps` and `maxReps` (whole 1–100, `maxReps ≥ minReps`), `weightKg?` (target; absent or null = none) |
| `revision` | whole number ≥ 0, default 0 |
| `lastPerformedAt?` | Date |

**Exercise snapshot** (routine items and session exercises): `itemId`, `source` (`catalog` or `custom`),
`exerciseId` (catalog: `<group>.<slug>`, ≤ 80 characters; custom: an ObjectId), `name` (copied when added),
`muscleGroup?`, `equipment?`, `loadType`, `restSeconds` (0–600 in 5 s steps), `notes?`.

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
| session set | `setId`, `type`, `planned?` (`minReps`, `maxReps`, `weightKg?`), `weightKg?` (actual; added weight for bodyweight), `reps?` (whole 0–100; required once done), `startedAt?`, `endedAt?`, `restTargetSeconds?`, `corrected` (weight or reps changed after recording) |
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
  `warmupSets`, `reps` (working), `volumeKg` (working: Σ weight × reps where a weight was recorded), `untimedSets`.
- **Per exercise:** `completedSets`, `warmupSets`, `reps`, `volumeKg`, `maxWeightKg` (working sets with ≥ 1 rep),
  `maxReps`, `bestE1rmKg` (Epley, 1–12 reps, external load only; always labelled an estimate), `activeSetMs`,
  `restMs`, `untimedSets`.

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
exercises × 5 sets = 150 sets; `tests/workout-sizes.test.ts`):

| What | Bytes |
|---|---|
| Routine save request (JSON) | 57 968 |
| Routine stored (BSON) | 59 430 |
| Active session autosave request (JSON: `revision`, `exercises`, `restTimer`) | 81 668 |
| Active session stored (BSON) | 79 706 |
| Completed session response (JSON, with summaries) | 90 553 |
| Completed session stored (BSON) | 84 492 |
| Limits | JSON body 102 400 (`100kb`); `fetch` keepalive 65 536 (all in-flight keepalive bodies together); BSON document 16 MiB |

The 150-set total and 300-character notes keep the largest autosave under the 100 KB body limit with ~20 KB to spare
(30 × 500-character notes would have left under 3 KB). Typical sessions (6 exercises × 4 sets) are a few KB.

**Unicode and JSON escaping.** Lengths are counted in UTF-16 code units, as `String.prototype.length` does. An
exhaustive test over every code unit the rules allow confirms that `JSON.stringify` (what the app's API client and
every browser produce) never spends more than **3 bytes per counted character**: `"`, `\` and line breaks are escaped
to 2 bytes, characters outside the Basic Multilingual Plane take 4 bytes for 2 code units, control characters and
lone surrogates are rejected. The measurements above therefore are the true maximum for those clients. JSON that
writes every non-ASCII character as a `\uXXXX` escape is also valid but up to twice as large (worst case: routine
90 548 B, autosave 114 068 B); such a request above 100 KB is rejected whole with 413, never truncated. The app's own
client never escapes this way.

**Keepalive limitation (for WM-11):** browsers reject a `fetch(…, { keepalive: true })` whose body, together with
other in-flight keepalive requests, exceeds 64 KiB, and the worst-case autosave (81.7 KB) exceeds it. The
autosave that runs when the app goes to the background must therefore not depend on keepalive for a full
session: send keepalive only when the body is under the limit, and always keep the unsent state on the device
until the server confirms it. A keepalive request can also simply be dropped by the browser.

## 8. Requirements recorded for later tasks

| Task | Requirement |
|---|---|
| WM-2 (FIT-31) | Catalog entries may carry an optional movement illustration (e.g. `illustration?: { src, license, author }`), absent in the first release; sessions never copy images. |
| WM-4 (FIT-33), WM-5 (FIT-34), WM-10 (FIT-39) | Creates run in a transaction with `lockAccountForWrite`; per-user counts (200 / 50) checked inside it; writes conditional on `revision`; duplicate-key errors mapped to 409 (`ACTIVE_SESSION_EXISTS`, start key → return the existing session). |
| WM-11 (FIT-40) | Offline completion drafts and unsent changes stay on the device until the server confirms them; keepalive only below 64 KiB (section 7). |
| WM-16 (FIT-44) | "All time" covers the whole history: never truncate silently. If a range ever has to be limited, the label must say so ("since <date>"). |
| WM-15 (FIT-45) | Tailwind scans `backend/`, so this backend change alters the frontend CSS and bundle hash (see FIT-26); the release must account for it. |
