# Exercise Progress redesign (FIT-54)

Epic FIT-54. Tasks: FIT-55 (API), FIT-56 (Exercise progress tab, table and cards), FIT-57 (performance charts),
FIT-58 (tests, documentation, release). Branch `fit-54-exercise-progress`, based on `main` 794c3b6 (Stage 9).

## 1. What changed for the user

**Progress** (`/progress`) has two tabs:

- **Exercise progress** (default): one exercise of one routine, workout by workout.
- **Overview** (`?tab=overview`): the previous Progress page unchanged (this week, weekly chart, records and trends,
  all records). Its exercise section is now titled "Records and trends".

Exercise progress, top to bottom:

1. **Workouts to compare**: Last workout · Last 3 workouts (default) · Last 6 workouts. These count *completed
   workouts of the routine that include the exercise*, never weeks. "Last workout" shows two columns: the latest
   workout and the one before it, so there is always something to compare with.
2. **Routine** then **Exercise** (native selects). Routines are listed by the most recent workout. A deleted routine
   stays selectable as "Name (deleted)"; workouts without a routine are under "Without a routine"; an exercise that
   was done in the routine but is no longer planned shows "(no longer in this routine)", a planned one never done
   "(not done yet)". All three choices are in the URL (`workouts`, `routine`, `exerciseKey`), so Back, reload and
   shared links keep them.
3. **Summary cards**: Working weight (latest, change vs previous workout), Estimated 1RM (latest, change),
   Personal record (the all-time record of the exercise and the date set), Strength change (estimated 1RM, first
   shown → latest workout, with the reason when it can't be computed: bodyweight, a single workout, missing data).
4. **Workout by workout table**: one column per workout, oldest left, latest right in the primary (lime) colour;
   the date links to the workout details. Rows: each working set ("Set 1 … n", weight × reps, numbered among working
   sets only), a Warm-ups row, Performance (working weight, total reps, volume, estimated 1RM, completed sets),
   Records (Initial record / New weight / New 1RM / Tied weight / New reps · 75 kg …), Change vs previous workout (percentages and
   "Reps at same weight"). A missing value is an em dash read as "none". On narrow screens the table scrolls sideways
   with the metric column sticky; a focused date is scrolled fully clear of that column.
5. **Performance**: chart type tabs Area · Bar (with a metric select) · Radar · Lines. Every chart has keyboard-
   focusable columns with a tooltip, a text description and a "Show data" table.

States: skeletons while loading; "The server is starting up" while Render wakes; offline and error messages, each
with Retry; "Nothing to compare yet" without completed workouts; "No completed workouts of X in Y yet"; notes when
fewer workouts exist than requested and when workouts of the routine were logged with another convention.

## 2. Architecture

```
ProgressView (tabs, URL)
├── ExerciseComparisonView ── useLoad(fetchComparisonOptions) ── GET /users/me/exercise-comparison/options
│   │                      └─ useLoad(fetchExerciseComparison) ─ GET /users/me/exercise-comparison
│   ├── SummaryCards
│   ├── ComparisonTable
│   └── PerformanceAnalytics ── ColumnChart (area | bar | indexed lines), RadarChart
└── OverviewTab (previous Progress content)
```

- **Server computes every figure.** `backend/src/workouts/comparison.ts` is pure (`buildComparison`,
  `percentChange`, `sameWeightReps`, `bestRepsByWeight`); `backend/src/services/exercise-comparison-service.ts`
  loads the data; the frontend only formats. Both the comparison and the existing Progress records use the same
  `workingMetrics(loadType, summary)` from `analytics.ts`, so weights, reps and the 1RM can't disagree. One
  deliberate difference: when the same exercise appears twice in one workout, the comparison adds both items into
  one workout column (one volume), while the Overview trends keep them as separate points.
- **Nothing derived is stored**: no new collection, field, index or migration. Every request reads the current
  workouts, so FIT-52 edits, warm-up changes, deletions and routine renames show at once; no client cache.
- `useLoad` (extracted from `ProgressView`) aborts the previous request when the selection changes and exposes the
  error for the offline / waking / error distinction (`isUpstreamUnavailable`).
- Charts are hand-written SVG in the `TrendChart` pattern (no chart library, no new dependency).

## 3. API (both `GET`, read-only, behind the same guards as the other analytics: database ready, signed-in session; every query is scoped to the user)

| Endpoint | Answer |
|---|---|
| `/api/users/me/exercise-comparison/options` | `{ routines: [{ routineId \| null, name, deleted, lastPerformedAt, exercises: [{ exerciseKey, name, inRoutine, workouts, lastPerformedAt }] }] }`, most recent first. 3 queries: current routines + 2 aggregations over the user's completed workouts. |
| `/api/users/me/exercise-comparison?routineId=&exerciseKey=&workouts=2\|3\|6` | `{ routine, exerciseKey, exercise, workouts[], records, strength, otherConventionWorkouts }` (types in `src/types/exercise-comparison.ts`). One aggregation that `$filter`s the exercise's items. |

Validation: `routineId` is a 24-hex id or `none`; exactly one `exerciseKey`; `workouts` 2, 3 or 6 — anything else
`400 VALIDATION_ERROR`. A routine id that is neither the user's routine nor in the user's workouts is `404
ROUTINE_NOT_FOUND` (another user's routine is indistinguishable from a missing one). Unauthenticated `401`.
Measured: 400 workouts of one exercise answer in < 2 s on the test machine with a < 12 KB payload (test
`exercise-comparison.test.ts`).

## 4. Calculation rules

| Figure | Rule |
|---|---|
| Sets used | Done **working** sets; warm-ups are listed apart and never counted. |
| Working weight | Heaviest working set with ≥ 1 rep, as entered (per dumbbell / per side / added weight). Bodyweight: added weight, null without it. |
| Total reps | Working reps; unilateral sets count both sides (×2), as everywhere in the app. |
| Volume | Σ weight × reps × loading factor (paired and unilateral ×2). Null when no working set has a weight (never 0 kg). |
| Estimated 1RM | Epley, weight × (1 + reps / 30), sets of 1–12 reps, external load only; the best set of the workout. Null for bodyweight. |
| % change | (current − previous) / previous × 100, rounded to 0.1; **null** when either value is missing or the previous is 0 (shown as "—"), never ±∞ or NaN, never −0. "No change" for 0. |
| Previous workout | The routine's previous completed workout with the exercise, also when it lies before the displayed window. |
| Reps at same weight | Reps at the current workout's heaviest working weight vs the previous workout at *exactly* that weight; nothing when the previous one had no set at it (more reps at a lower weight is not an improvement). |
| Records | Over the exercise's whole history in **every** routine with the same convention: above every earlier workout = New, equal = Tied. The first workout with a value is the **Initial record** (status `initial`): the baseline, shown as one neutral label without a trophy and never as an improvement. Reps records per exact weight, from the second workout at that weight (the first one at a weight is a baseline). |
| Strength change | Estimated 1RM, first displayed → latest workout; unavailable for bodyweight, a single workout, or a missing value. |
| Conventions | A routine's workouts logged with another load type or loading are not mixed in; their count is shown. |
| Order | Local start date, then start time, then id; dates are shown in the workout's own local date. |

**Chart normalisations.** Lines: each metric indexed to its first displayed workout = 100 (a metric whose first
value is missing or 0 can't be indexed and is left out, with a note). Radar: per axis, the larger of the first and
latest workout = 100; axes without a positive value are omitted; needs ≥ 2 workouts and ≥ 3 axes. Area and bar use
real units with a single y-axis (no dual axis). Series colours chart-1, chart-3, chart-4, chart-5 (validated), with
dash patterns and a legend so colour is never the only cue.

## 5. Compatibility

- Additive endpoints only; no change to existing responses, models or indexes. An older app ignores them.
- The frontend released before the backend shows the error state with Retry on Exercise progress; Overview keeps
  working (old endpoints). That is why the backend goes first.

## 5b. Performance (measured before release)

Isolated benchmark (in-memory MongoDB 8, local Node; 2 users × 4 and 8 years, 4 workouts a week, 6 exercises each;
the API process in the same machine). Times are end to end per request, median / p95.

| History | options | comparison (2 / 3 / 6) | payload | Node-side work per comparison request |
|---|---|---|---|---|
| 4 years (832 workouts) | 56 / 65 ms | 20–22 / 23–31 ms | 2.4 / 3.2 / 5.7 KB | ~6 MB short-lived heap |
| 8 years (1,664 workouts) | 111 / 140 ms | 29–34 / 38–54 ms | 2.4 / 3.2 / 5.8 KB | ~12 MB short-lived heap |

- Query plans: the comparison uses the `completed_by_exercise` index (`userId, exercises.exerciseKey,
  localStartDate`) and reads only workouts with the exercise (278 of 832); options use `history_by_local_date` and
  read the user's completed workouts once per aggregation (two). No collection scans; no other user's documents.
- Memory: no growth over 300 requests (heap 42 → 39 MB after GC); the per-request heap is freed. Render's 512 MB
  leaves ample room; the free plan's shared CPU makes requests several times slower than measured here, in line
  with the existing Progress endpoints (exercise progress measured at 15 / 25 ms on the same data).

## 6. Manual QA checklist (production, after Stage 11)

Windows Chrome, iPhone Safari, iPhone PWA (Android stays with FIT-53, not verified).

1. Progress opens on Exercise progress; Overview tab shows the previous page and its links still work.
2. Last workout / Last 3 / Last 6 show 2 / ≤ 3 / ≤ 6 columns; the URL keeps the choice after reload.
3. Change routine → the exercise list follows; a deleted routine shows "(deleted)" and its workouts.
4. Working weight, 1RM and volume match the workout details of the same days (spot-check one unilateral exercise).
5. Edit a finished workout (FIT-52: weight and a warm-up) → return to Progress: the table shows the new values.
6. Delete a workout → its column disappears, the previous one takes its place.
7. Phone portrait: the table scrolls sideways, the metric column stays, nothing else scrolls sideways; Tab through
   the table with a keyboard (desktop) and the focused date is never hidden.
8. Each chart type: tooltip on tap/focus, "Show data" table; toggle lines on and off.
9. Airplane mode → offline message and Retry; back online → Retry loads.
10. Light and dark themes readable; VoiceOver reads the table's "none" for empty cells.
11. An exercise's very first workout shows "Initial record" (no trophy), never "New"; the Radar chart's axis labels
    are fully visible on the phone.

## 7. Release plan (backend first)

Same procedure as Stages 1–9 (`docs/workout-release-procedure.md`) with `release-stage.ps1` extended to stages
10–11. The extended script keeps the `${local}:` fix.

| Stage | Branch | Tree | Deploys | Contents |
|---|---|---|---|---|
| 10 | `release/10-fit-54-backend` (= commit `1cfb606`) | `fb652de` | API (app identical) | FIT-55 endpoints and the Initial record |
| 11 | `release/11-fit-54-frontend` | tree of the final `fit-54-exercise-progress` commit | App | FIT-56–58 screens, tests, docs |

1. Stage 10: `-Stage 10 -DryRun`, then `-Stage 10 -PrepareOnly`, then (after approval) `-Stage 10`. Then the
   production checks with the dedicated test account (41 checks, test data deleted at the end):
   `powershell -NoProfile -ExecutionPolicy Bypass -File "$HOME\Downloads\fitness-verify\verify.ps1" -Stage 10`.
   It confirms the app is unchanged, the endpoints are live and protected, the server's figures for three test
   workouts (Initial record included), a FIT-52 correction and deletion, and a renamed and a deleted routine.
2. Stage 11 only after Stage 10 passed in production: same three runs, then `verify.ps1 -Stage 11` (34 checks: the tab,
   table, Initial record, periods, all four charts with data tables, 360 px layout, a FIT-52 correction and an
   in-app deletion, Overview; screenshots go to `Desktop\fitness-ai-release`), then the checklist in section 6.
3. Both verification modules were run against an isolated local real stack before release: Stage 10 against the
   Stage 10 tree (previous app + new API) 41/41, Stage 11 against the final tree 34/34, and Stage 11 refuses to run
   on the previous app.

### Rollback

- Stage 11 problem: Cloudflare → `fitness-ai` → Deployments → roll back to
  `3d595ae4-6e3d-4e10-bcc6-0d731bf90bf8` (the version before Stage 11). The API can stay: the previous app works
  with it (checked on the real stack before release).
- Stage 10 problem (or both): Cloudflare first (as above, if Stage 11 is live), then Render → `fitness-ai-api` →
  Events → roll back to `dep-dccs3ejbc2fs73coighg` (the deploy before Stage 10).
- No migration and no data to restore: the new code writes nothing. `main` keeps the merges; a revert pull request
  (`git revert -m 1 <merge>`) only after the rollback is live, and with approval.
- Then record the failure in Jira (FIT-54) before anything else.

## 8. Release record (production)

| | Stage 10 (backend) | Stage 11 (frontend) |
|---|---|---|
| Pull request, merge, tree | #15, `3c8b3e7`, `fb652de` | #16, `f6d6b7c`, `822184e` |
| Merged by | GitHub, outside the release script (00:00:22, 23 Dec); confirmed afterwards with `-AfterMerge` | the release script (12:54:52, 23 Dec) |
| Deployed | Render `dep-dclf5u5bedkc73a03nbg` | Cloudflare version `e0069b35-1439-49e7-8935-9fb937235685`; app `index-DeYpVEqs.js` / `index-DGc7laDh.css` |
| Rollback targets | Render `dep-dccs3ejbc2fs73coighg`; Cloudflare `880e8342-c07a-4848-8836-76185ebb6d5a`; main `794c3b6` | Cloudflare `3d595ae4-6e3d-4e10-bcc6-0d731bf90bf8`; main `3c8b3e7` |
| App unchanged by the backend stage | `index-C3iQmzxO.js` / `index-CGOHwKcl.css` before (22 Dec 23:41) and after (23 Dec 12:44), from the release logs | — |
| Production verification | `verify.ps1 -Stage 10`: 41/41, run `202612231042-d5ba` | `verify.ps1 -Stage 11`: 34/34, run `202612231116-1e86` |
| Manual QA (section 6) | — | Windows Chrome 11/11. iPhone Safari and the installed iPhone PWA: **not yet confirmed**. Android: not verified (FIT-53). |

Release logs: `Desktop\fitness-ai-release\stage-10*.txt`, `stage-11*.txt`. The release script (`Downloads\release-stage.ps1`)
keeps the PowerShell fixes `${local}:` and `${merge}:` (a variable directly followed by `:` must be written in
braces, or PowerShell reads it as a drive or scope name).

Lessons from this release:

- Merge only by running the stage without options after `-PrepareOnly`; never with GitHub's merge button or
  auto-merge. A stage merged outside the script is confirmed with `-AfterMerge`, using only the script's own logs and
  Git as evidence.
- Do not re-run a stage after "Done": the script now reports a stage it already released and changes nothing.
- Answer each rollback prompt with the version that was live *before* the merge (the first `-AfterMerge` run of
  Stage 10 recorded the then-active Cloudflare version `e0069b35…`, which is Stage 11's; it was stopped and the
  second run recorded `880e8342…`).

## 9. Known limitations

- Records and the strength change use the estimated 1RM (Epley), an estimate, labelled as such.
- Workouts logged with a different convention of the same exercise are counted but not compared.
- Not yet confirmed on physical iPhones (Safari and the installed PWA); Android is not verified (FIT-53).
- Very long histories are read in one aggregation per request (fine for hundreds of workouts per user; measured
  above).
