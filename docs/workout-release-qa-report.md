# Workout Management (FIT-29): release readiness and QA report (FIT-45)

Status: implemented and verified locally, 30 Nov 2026. **Nothing is pushed or deployed** (GitHub access is
suspended). Real-device checks are still open (section 7). Results from emulated devices (Playwright, Chromium)
are reported separately from real devices, as FIT-45 requires.

Unpublished milestones, in dependency order:

| Milestone | Local branch | Commits |
|---|---|---|
| FIT-49 (exact planned reps, expand phase) | `fit-49-backend-expand`, `fit-49-frontend` | 71bd44d, bb0515b |
| FIT-39–41 (sessions API, active workout, timers) | `fit-39-41-workout-sessions` | e9ba817, 5215a28, f72d783 |
| FIT-42–44 (history, progress and records, weekly analytics) | `fit-42-44-history-analytics` | 33aafb6, 3ddf338, cb67361, d80dd72, 918557a |
| FIT-45 (this report; includes FIT-26) | `fit-45-release-readiness` | 455917b … c21f6c4, then this report |

## 1. Changes made in FIT-45

| Change | Why |
|---|---|
| Tailwind scans only `src/` and `index.html` (FIT-26) | A backend-only or docs-only change no longer changes the frontend build, so every backend stage below leaves the deployed app byte-identical. Verified: adding classes to files in `backend/`, `docs/` and `e2e/` leaves all 40 files of `dist/` identical; the same class in `src/` appears in the CSS. CSS removed: `.lowercase`, `.resize`, `.transform`, `.transition` and five `@property --tw-rotate/skew-*` rules, generated from words in backend and docs files. No file in `src/` or `index.html` uses any of them, so nothing on screen can change. Size 66,961 → 65,954 bytes. |
| Volume "—" instead of "0 kg" | A bodyweight-only workout, week or exercise has no training volume; "0 kg" read as zero strength. History cards, workout details, the workout summary and This week now show "—"; the weekly volume chart shows no bar and "No data". Added-weight volume is unchanged. |
| Exercise progress returns the newest 20 points | 4 years of one exercise (1,040 workouts) was a 340 KB response; now 7 KB. Records and record flags are still computed over the whole history; `?limit=` allows 1–200; `totalPoints` gives the full count, shown as "N workouts in total" under Recent workouts. Records and the All time chart are unaffected (section 5). |
| Real-stack browser tests (CI job ready to add, `docs/ci.md`) | Section 3. |
| Security and performance tests | Sections 4 and 5. |
| Sign-out test: offline means requests fail | Playwright's offline emulation lets mocked requests through, so a retry could "save" while offline (failed once in a full run). The test now also fails API requests while offline. The app was correct: it retries and reports offline on a real network failure. |
| FIT-50 created | The contract phase of FIT-49 (retire rep-range requests and the mirror), with the conditions for when it is safe. |

## 2. Acceptance criteria coverage

| Task | Criteria | Evidence |
|---|---|---|
| FIT-35 | 320–1920 px, both themes, 44 px targets, axe 0, workout screens lazy | Overflow spec (all widths, both themes), axe in every spec, touch-target checks; workout pages are separate chunks. The app shell now includes the active-workout sync and resume banner (section 5). |
| FIT-36 | Create and edit persist after reload, leave warning, keyboard, axe, convention warning after duplication | Mocked Playwright and component tests; real stack: create, edit, reload. |
| FIT-37 | Library and custom exercise add, custom saved for later, search and filters combined | Mocked Playwright; real stack: custom exercise created and stored. |
| FIT-38 / FIT-49 | Each set on its own, same validation client and server, bodyweight without weight, numeric keypads | Unit and API tests, `inputMode` checks in Playwright. |
| FIT-39 | One active workout under concurrency, idempotent start and complete, ownership, summary sums, routine untouched | API tests (20 simultaneous starts, double completes); security matrix (section 4). |
| FIT-40 | Nothing lost after refresh, closing or offline; one history entry per finish; summary matches server; 44 px; axe | Mocked Playwright; real stack: reload mid-rest, offline set synced later, finish. Sign-out guard (FIT-42–44 milestone). |
| FIT-41 | Times within ±1 s after refresh, reopen, offline, locked screen, background, clock jump; pause across reload | Fake-timer unit tests and Playwright with a mocked clock. **Locked screen and background on real phones: section 7.** |
| FIT-42 | Newest first, totals, details, pagination, states, deletion with recalculation, snapshots, ownership | API and component tests; real stack: history, details, delete, records recalculated. |
| FIT-43 | Records, previous performance, e1RM, warm-ups excluded, conventions kept apart, gaps not zeros, correct after deletion | API and component tests; real stack: heaviest weight 50 kg → 40 kg after deleting the heavier workout. |
| FIT-44 | Weekly totals, Monday–Sunday in the workout's time zone, partial week, real data only | API tests (Jerusalem, Auckland, Berlin DST, > 3 years); real stack: This week (so far). |
| FIT-45 | Every suite passes; device checklist on both platforms; no open High/Highest bugs; emulated vs real reported apart; no deployment without approval | Suites: section 6. **Device checklist: not done (section 7).** No High/Highest bugs open in the code; the FIT-29 tasks themselves stay open until release. |

## 3. Real-stack verification (emulated devices)

`npm run test:real-stack` (details in `docs/ci.md`): production build served by `wrangler dev` with the real Worker
proxy and shared secret, the compiled API, a throwaway MongoDB replica set. No mocks, real time, and any request to a
host other than `localhost` fails the test.

One test per browser project (Pixel 7 light, Desktop Chrome dark), each with a new account:
registration and sign-in → custom exercise → routine created, edited, reloaded → start → timed set → reload during
rest → offline set (server unchanged) → back online (server has it) → finish → second, heavier workout →
history and details (actual weights, untimed set) → records and weekly analytics → delete the heavier workout
(records back to 40 kg, one completed workout in the database) → delete the account (no user, session, profile,
custom exercise, routine or workout left in the database; no workout copy left in the browser). axe on details and
progress.

Result: 2 passed.

## 4. Security and data integrity audit

| Area | Result | Evidence |
|---|---|---|
| Authentication | Every workout endpoint answers 401 without a session and changes nothing | `tests/workout-security.test.ts` |
| Cross-account isolation | 24 endpoints called by another account with the owner's ids: 404 for every addressed resource (never 403), lists empty, no id or name of the owner in any response, owner's data byte-identical afterwards | same |
| CSRF | Every write from another origin or without `Origin`: 403, nothing changed | same |
| Query injection | Express 5 parses queries with the "simple" parser: `status[$ne]` is a plain unknown key, never an operator object; the list stays completed-only | same |
| Input validation | Bad cursor, limit, range, time zone, progress limit: 400 with field errors; malformed ids: 404; never 500 | same |
| Existence probing | A well-formed key of an unknown or another user's exercise reads as "no workouts" (200, empty), so it reveals nothing | same |
| Mass assignment | `userId`, `status`, `summary`, `lastPerformedAt` in start, autosave, complete, routine and custom-exercise requests: 400, nothing stored | same |
| Request size | Bodies over 100 KB: 413 before parsing; the Worker refuses more than 1 MB | same; `worker/proxy.test.ts` |
| Rate limits | Workout writes per user (429 with Retry-After), reads unaffected; 120 requests a minute per IP overall | same; `tests/rate-limit.test.ts` |
| Races and idempotency | Two parallel deletes of one workout: one 204, one 404; a parallel finish keeps the routine's last-performed date right; deleting falls back to the previous workout or clears the date | same; FIT-39 tests (20 simultaneous starts, double complete, revision conflicts) |
| Account deletion and concurrent writes | Account lock serialises deletion against every workout write | `tests/account-deletion.test.ts`, section 6 of the architecture; real stack checks the database is empty |
| Snapshot integrity | Renaming or deleting exercises and routines never changes history | `tests/workout-history.test.ts` |
| Local storage | Per-user key, validated on read, removed on sign-out, sign out everywhere and account deletion; unsaved changes need an explicit choice before sign-out | `session-store.test.ts`, `sign-out-guard.test.ts`, Playwright |
| Offline data loss | Nothing is dropped until the server confirms it; 401, 429, 5xx and network errors keep the data | `workout-sync.test.ts`, Playwright, real stack |
| Keepalive and payload limits | Background saves use keepalive only up to 60,000 bytes; larger ones go as a normal request and stay on the device until confirmed (largest possible autosave: 60,308 B) | `workout-sync.test.ts`, `workout-sessions.test.ts` |
| Deployment and rollback | Section 8 | — |

**Findings fixed:** none in the API security controls. The data-integrity and UI defects are fixed in section 1.

**Accepted risks**
- **Shared-IP rate limit, accepted temporarily by the product owner (30 Nov 2026).** The general limit is 120 API
  requests a minute per IP, shared by everyone behind one address (gym Wi-Fi, carrier NAT). One user's normal use
  needs far less: the whole real-stack lifecycle is about 60 requests. Monitoring after each release stage and
  weekly for the first month:
  - Count `429` responses on `/api/*`, in Cloudflare's Worker analytics or logs (status codes per path) and in
    Render's HTTP request logs. The API returns `{"error":{"code":"RATE_LIMITED"}}`.
  - Investigate any `429` on a read endpoint (`GET /api/users/me/...`) or on `/api/auth/me`: those mean real users
    sharing an IP, not abuse. Investigate too when more than 20 `429`s a day come from one IP, or when users report
    "Too many requests".
  - Then: raise the general limit (for example to 300 a minute), or key it by signed-in user instead of IP, keeping
    the per-IP and per-email login limits as they are. Workout writes already have their own per-user limit.
- **Stored workout after a session expires**, tracked in FIT-51. A copy stays in `localStorage` so unsynced sets
  aren't lost. Someone using the same browser profile offline could open "Continue workout". It is limited to the
  same device and browser profile, and removed on the next sign-out.

## 5. Performance

API, 4 years × 5 workouts a week (1,040 workouts, 6 exercises × 4 sets) for one user next to 400 workouts of other
users (`tests/workout-performance.test.ts`, local MongoDB):

| Request | Time | Plan |
|---|---|---|
| History, first page / page 2 | 38 / 49 ms | IXSCAN `history_by_local_date` |
| Personal records | 34 ms | IXSCAN, 1,040 documents (the user's own only) |
| Exercise progress | 63 ms (7 KB) | IXSCAN `completed_by_exercise` |
| Exercise weekly, all time | 36 ms | IXSCAN |
| Weekly analytics, all time / 12 weeks | 26 / 8 ms (61 KB / small) | IXSCAN |
| Exercise context at start (6 exercises) | 93 ms | IXSCAN |

**Progress response limit and the All time chart.** `GET /exercise-progress/:key` returns only the newest 20 points.
That list feeds only "Recent workouts" (8 shown, with "N workouts in total"). Records come from the whole
history, and the charts come from `/exercise-progress/:key/weekly`, which reads every workout: All time starts at
the first workout's week and has one row per week. A test checks this with 30 workouts over 3 years: 20 points are
returned, the record from the oldest workout is still found, and the All time chart has all 30 workouts
(`tests/workout-history.test.ts`). No regression.

No query on `workoutsessions` scans the collection or reads another user's documents (asserted from the MongoDB
profiler). Records and analytics read all of one user's completed workouts, so they grow linearly with that user's
history; at 4 years they stay under 100 ms, so no caching or pre-computation is added.

Memory (compiled API, same data, 20 rounds of the 6 requests above in parallel): 105 MB idle, 158 MB peak, against
Render's 512 MB.

Frontend (gzip): the initial load is 162 KB of JavaScript (production today: 147 KB). The difference is the
active-workout sync, resume banner and sign-out guard, which must be in the app shell to recover a workout on any
page. Workout, history, details and progress screens load on demand (largest: Add Exercise 13 KB, Active workout
10 KB, Progress 6 KB, Details 3 KB). CSS 12.8 KB.

## 6. Regression results (emulated)

| Suite | Result |
|---|---|
| Frontend lint, typecheck, build, PWA check | Pass |
| Frontend unit and component tests | 949 / 949 |
| Backend lint, typecheck, build | Pass |
| Backend tests (MongoDB replica set) | 805 / 805 |
| Playwright, mocked API (phone and desktop, light and dark, axe, overflow 320–1440 px) | 303 passed, 78 skipped by design |
| Real stack (section 3) | 2 / 2 |
| Each release stage (section 8) | See section 8 |

## 7. Manual QA procedure (physical devices)

Automated coverage is emulated: Chromium with Pixel 7 and desktop profiles, mocked and real-stack. It can't cover
WebKit on iOS, installed PWAs, locked screens, real backgrounding, real network switching, sound and vibration.
Those need the devices below. Run this against production after stage 5 (the active workout), and again after
stage 7 (history and progress). Use a dedicated test account, and record pass or fail per column with the date and
the app version (the asset name in View Source).

Devices: **Windows** (Chrome or Edge, current), **iPhone Safari** (iOS 17 or later), **iPhone PWA** (Share → Add
to Home Screen, opened from the icon), **Android** (Chrome and the installed app).

| # | Check | Automated (emulated) | Windows | iPhone Safari | iPhone PWA | Android |
|---|---|---|---|---|---|---|
| 1 | Sign in; create a routine with a custom exercise; edit it; reload: changes kept | Playwright mocked and real stack | ✓ | ✓ | ✓ | ✓ |
| 2 | Numeric keypad on weight and reps; touch targets comfortable one-handed | Playwright `inputMode` and 44 px checks | — | ✓ | ✓ | ✓ |
| 3 | Start a workout; time a set; reload during rest: timer still correct | Playwright mocked clock, real stack | ✓ | ✓ | ✓ | ✓ |
| 4 | Lock the phone during a rest countdown, unlock after it should have ended: time right; no alert promised while locked | Unit tests (clock jumps) only | — | ✓ | ✓ | ✓ |
| 5 | Background the app for 2 minutes mid-set, return: set time includes the gap | Playwright visibility simulation | — | ✓ | ✓ | ✓ |
| 6 | Switch Wi-Fi ↔ mobile data mid-workout; airplane mode for one set: "Offline (kept on this phone)", then "Saved" | Playwright offline, real stack | ✓ (disconnect network) | ✓ | ✓ | ✓ |
| 7 | Close the app mid-rest (swipe away or close the tab), reopen: workout resumes with right times | Playwright reload only | ✓ | ✓ | ✓ | ✓ |
| 8 | Finish a workout in airplane mode, reopen online: appears once in History | Playwright mocked | — | ✓ | ✓ | ✓ |
| 9 | Sign out with an unsaved change (offline): Stay / Discard / Save dialog; Stay keeps it | Playwright mocked | ✓ | ✓ | ✓ | ✓ |
| 10 | Rest alert when the countdown ends with the app open: sound (all), vibration (Android only) | Unit tests (no promise where unsupported) | ✓ sound | ✓ sound | ✓ sound | ✓ sound + vibration |
| 11 | History: details show actual weights, set times, rest, notes; bodyweight-only volume "—"; delete updates records | Unit, Playwright, real stack | ✓ | ✓ | ✓ | ✓ |
| 12 | Progress: 4/8/12 weeks and All time; exercise selector; charts readable; "Show data" tables | Unit, Playwright (axe, overflow) | ✓ | ✓ | ✓ | ✓ |
| 13 | Light and dark theme (system setting) on every screen above | Playwright both themes | ✓ | ✓ | ✓ | ✓ |
| 14 | PWA update: after a frontend stage, the open app shows the update prompt and reloads to the new version | Unit test (`ServiceWorkerUpdates`), `verify:pwa` | ✓ | ✓ | ✓ | ✓ |
| 15 | Screen reader pass on the active workout and Progress: VoiceOver (iPhone), TalkBack (Android), NVDA or Narrator (Windows) | axe (automated rules only) | ✓ | ✓ | — | ✓ |

**Stop rule:** any data loss (a set missing after sync, a duplicate history entry, a wrong time after locking) is a
release blocker. Roll back the frontend stage (section 8) and open a Highest bug.

## 8. Release plan

The order is backend before frontend for every contract change, one pull request per stage, each merged only after
the previous stage is verified in production. Every stage was built locally as its own branch (`release/1-…` to
`release/7-…`) on top of the previous one, and its CI was run locally (section 8.2). Merging into `main` deploys:
Render (API) when `backend/**` changes, Cloudflare Workers Builds (app) on every merge.

### 8.1 Stages

| # | Branch | Contents | Deploys | Production check | Rollback |
|---|---|---|---|---|---|
| 1 | `release/1-fit-26-tailwind` | `src/styles/index.css` only | App (CSS only) | App loads, both themes look unchanged; CSS file name changes | Cloudflare: previous version |
| 2 | `release/2-fit-49-backend` | FIT-49 backend | API; app identical (FIT-26) | Section 8.3, stage 2 | Render: previous deploy (stored exact sets keep a valid range) |
| 3 | `release/3-fit-49-frontend` | FIT-49 frontend | App | Edit a routine: exact reps saved and shown | Cloudflare: previous version (old app reads the mirror) |
| 4 | `release/4-fit-39-backend` | Sessions API | API | `GET /api/users/me/workout-sessions/active` answers 204 when signed in | Render: previous deploy (roll back stage 5 first if live) |
| 5 | `release/5-fit-39-41-frontend` | Active workout, timers, sign-out guard | App | Start, log a set, reload, finish a short workout on a test account | Cloudflare first, then backend if needed; stored workouts stay |
| 6 | `release/6-fit-42-45-backend` | History, progress, records, analytics API; FIT-45 API and tests | API | `GET …/workout-sessions?status=completed` and `…/workout-analytics/weekly` answer 200 | Render: previous deploy (roll back stage 7 first) |
| 7 | `release/7-fit-42-45-frontend` | History and Progress screens, volume "—", real-stack tests, docs | App | History, details, delete, Progress on a test account | Cloudflare: previous version |

### 8.2 CI of each stage (run locally, 30 Nov 2026)

Each stage branch checked out on its own and the CI jobs run as in `.github/workflows/ci.yml` (Linux, Node 22,
MongoDB replica set, Chromium). Trees are given because they don't change when the branches are rebuilt.

| # | Tree | Frontend (lint, typecheck, tests, build, PWA) | Backend (lint, typecheck, tests, build) | Playwright (mocked) | Frontend build vs previous stage |
|---|---|---|---|---|---|
| 1 | `315d389` | Pass, 866 tests | Pass, 735 tests | 261 passed | (CSS change only) |
| 2 | `bb0d07e` | Pass, 866 | Pass, 746 | = stage 1 | Byte-identical (FIT-26) |
| 3 | `3620def` | Pass, 866 | Pass, 746 | 261 passed | Changed (FIT-49 editor) |
| 4 | `c970e84` | Pass, 866 | Pass, 746 | = stage 3 | Byte-identical |
| 5 | `516c3e3` | Pass, 931 | Pass, 771 | 279 passed | Changed (active workout) |
| 6 | `fbd5e1a` | Pass, 931 | Pass, 805 | = stage 5 | Byte-identical |
| 7 | = `fit-45-release-readiness` | Pass, 949 | Pass, 805 | 303 passed | Changed (history, progress) |

Stages 6 and 7 were run again after the last code changes (the All time coverage test and "workouts in total");
stage 7's later commits change only docs. Stage 7 also passed the real-stack test (2 of 2).

**Ancestry after each merge.** A simulation of the whole sequence on a local copy checked every stage. Each stage
was brought up to date with `main` using the procedure's update merge, which matched a real `git merge` with the
same tree and no conflicts. Each was then up to date with `main` (strict check policy) and merged with "Create a
merge commit". After every stage, `main`'s tree equals that stage's tree. Each pull request carries 1 commit (stage 1)
or 2 commits (the stage and its update merge). "= stage n": the frontend build and the e2e files are identical to
that stage, and Playwright uses a mocked API, so the result can't differ. The first run of stage 6 found a lint
error in the new performance test (a `console` call), fixed before the branches were rebuilt.

The step-by-step commands for each stage (push, pull request, checks, rollback targets, merge, deployment,
verification, Jira) are in `docs/workout-release-procedure.md`.

### 8.3 Production verification (each stage)

Use a dedicated test account, never real users' data, and no secrets on the command line.

1. Before merging: note the live Render deploy and the active Cloudflare version (rollback targets); CI green on
   the pull request; `git log origin/main..<branch>` shows only that stage's commits.
2. After a backend stage: Render deploy finished; `GET /api/health` 200; the check in the table; the app still works
   (it is unchanged, same asset names).
3. After a frontend stage: hard reload (or wait for the service worker update prompt); the check in the table; no
   console errors; light and dark.
4. Stage 2 (FIT-49 backend): save a routine set from the current app and read it back: `GET` includes `reps` and
   `minReps = maxReps`; an existing range set reads unchanged.
5. Watch Render logs for 15 minutes after each backend stage: no 5xx, no `GuardedWriteError`.

### 8.4 Rollback

- **Frontend:** Cloudflare → Workers & Pages → `fitness-ai` → Deployments → roll back to the noted version. Workouts
  in progress stay on the device and on the server.
- **Backend:** Render → `fitness-ai-api` → Events → roll back to the noted deploy. Roll back the matching frontend
  first, so no client calls endpoints that are gone; a frontend left on a newer version shows error states with
  Retry and keeps workouts on the device (only the API's own `SESSION_NOT_FOUND` ends a workout).
- **Data:** no migration in any stage. New collections and fields are ignored by older releases (tested for FIT-49
  against the previous schema). Never drop or rewrite stored workouts as part of a rollback.

### 8.5 Production results (released 1–6 Dec 2026)

All seven stages were merged one at a time through pull requests, each with the three required CI checks, and
verified in production with a dedicated test account (`fitness-verify` for the automated part, section 7 on
physical devices). Rollback targets were recorded before each merge; none was used.

| # | PR | Merge | Production checks | Deploy (after the stage) |
|---|---|---|---|---|
| 1 | #6 | `bc0634a` | Assets byte-identical to a local build; both themes unchanged | Cloudflare (CSS only) |
| 2 | #7 | `d6c6884` | API exact and range sets, validation, cleanup: all passed | Render `dep-dc7j5rkipgvc738anol0` |
| 3 | #8 | `ade8c17` | Editor: exact reps, weight, set types, legacy ranges, no-op save keeps the revision | Cloudflare |
| 4 | #9 | `f22b154` | Sessions API: 23/23 | Render `dep-dc9apf3rjlhs73fq8de0` |
| 5 | #10 | `9e20fcf` | Active workout: 23/23; devices (below) | Cloudflare `fb517341-5ee2-407a-b81b-46e54a1b1678` |
| 6 | #11 | `52f7c9f` | History, progress, records, analytics API: 32/32 | Render `dep-dcapjfk0916s73dundi0` |
| 7 | #12 | `0eb61ad` | History and Progress: 19/19; devices (below) | Cloudflare `bea671c9-06cb-48ed-86c5-fae97b6dac46` |

Physical devices (section 7), production, dedicated test account:

| Stage | Windows | iPhone Safari | iPhone PWA | Android |
|---|---|---|---|---|
| 5 (rows 1–10, 13–15) | 9/9 passed | 13/13 passed | 12/12 passed | **Not verified** |
| 7 (rows 8b, 11–15) | 5/5 passed | 6/6 passed | 5/5 passed | **Not verified** |

**Android exception.** No Android device was available. Releasing stage 7 before Android QA was approved by the
owner as a release-gate exception (6 Dec 2026): Android stays "not verified", FIT-40 to FIT-45 and the epic FIT-29
stay open until FIT-53 (physical Android QA) is done, and an Android problem reported in production triggers a
Cloudflare rollback of the affected frontend stage. Assessed risk: the installed app's lifecycle under Android
memory pressure, the system Back button and TalkBack were not checked on a device; offline storage, sync, timers
and the update prompt run on the same browser engine as the verified Windows Chrome, and the stricter iOS lifecycle
checks passed.

**Known observation.** On stage 7, the built-in browser pane used for verification reported that the page wrote to
the clipboard when "Reload to update" was clicked; investigated under FIT-52's preparation (see FIT-45).
