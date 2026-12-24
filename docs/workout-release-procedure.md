# Workout Management release procedure (FIT-29, prepared in FIT-45)

The procedure to release the seven stages listed in `docs/workout-release-qa-report.md`, section 8. Run it one
stage at a time, from the local repository (Git Bash on Windows, or any Bash). Commands never touch the working tree,
so unrelated local changes stay as they are.

**Stop rule.** If any check below fails, stop. Don't merge, and don't start the next stage. If the stage is already
deployed, roll back as in step 9, then record the failure in Jira (FIT-45) before doing anything else.

## 0. Once, before stage 1

```bash
git fetch origin
git rev-parse origin/main                       # expect 35a57733bbba55ae68062a7a0d2c923bf73a9c43 (production today)
git remote -v                                   # origin = https://github.com/mahmodkhashan38-stack/Fitness_AI.git
```

- **Close PR #5** (`fit-49-backend-expand`) without merging. Stage 2 replaces it, because PR #5 doesn't contain
  FIT-26. Comment: "Superseded by release/2-fit-49-backend (FIT-45 release plan)." Keep the remote branch; it isn't
  used.
- **Merge method for every pull request:** "Create a merge commit". Don't squash or rebase: the next stage is built on
  the exact commits of this one.
- **Don't use "Update branch" on GitHub.** Step 1 updates the branch locally, before it is pushed.
- **`main` is protected** (ruleset "Protect main"): changes only through a pull request, the three CI checks below are
  required, and the branch must be up to date with `main` (strict). Force pushes and deletion are blocked. No
  approving review is required by the ruleset, so the approval is the product owner's explicit go for each stage.

Required checks (exact names):
- `Frontend (lint, typecheck, unit tests, build, PWA)`
- `Backend (lint, typecheck, tests, build)`
- `End-to-end (Playwright, Chromium)`

## Stages

| # | Branch (`CUR`) | Previous stage (`PREV`) | Expected tree | Deploys | Pull request title |
|---|---|---|---|---|---|
| 1 | `release/1-fit-26-tailwind` | — (`main`) | `315d389` | App only | build(frontend): scan only the app's sources with Tailwind (FIT-26) |
| 2 | `release/2-fit-49-backend` | `release/1-fit-26-tailwind` | `bb0d07e` | API (app identical) | feat(api): exact planned reps, rep ranges kept (FIT-49, expand phase) |
| 3 | `release/3-fit-49-frontend` | `release/2-fit-49-backend` | `3620def` | App | feat(web): plan exact reps in the routine editor (FIT-49) |
| 4 | `release/4-fit-39-backend` | `release/3-fit-49-frontend` | `c970e84` | API (app identical) | feat(api): workout sessions API (FIT-39) |
| 5 | `release/5-fit-39-41-frontend` | `release/4-fit-39-backend` | `516c3e3` | App | feat(web): active workout, offline sync, timers, sign-out guard (FIT-40, FIT-41) |
| 6 | `release/6-fit-42-45-backend` | `release/5-fit-39-41-frontend` | `fbd5e1a` | API (app identical) | feat(api): history, progress, records, weekly analytics; release checks (FIT-42–45) |
| 7 | `release/7-fit-42-45-frontend` | `release/6-fit-42-45-backend` | = `fit-45-release-readiness` tree | App | feat(web): history and progress screens; real-stack tests; release docs (FIT-42–45) |
| 8 | `release/8-fit-52-backend` | `release/7-fit-42-45-frontend` | `715cef7` | API (app identical) | feat(api): correct finished workouts and recorded set times and types (FIT-52) |
| 9 | `release/9-fit-52-frontend` | `release/8-fit-52-backend` | = `fit-52-workout-editing` tree | App | feat(web): edit finished workouts, set-time corrections, focus not obscured (FIT-52) |
| 10 | `release/10-fit-54-backend` | `release/9-fit-52-frontend` | `fb652de` (commit `1cfb606`) | API (app identical) | feat(api): exercise comparison across a routine's latest workouts (FIT-55) |
| 11 | `release/11-fit-54-frontend` | `release/10-fit-54-backend` | = `fit-54-exercise-progress` tree | App | feat(web): Exercise progress tab, comparison table and charts (FIT-54) |

Stages 8 and 9 (FIT-52) follow the same steps; details, compatibility and rollback in
`docs/fit-52-workout-editing.md`. Stages 10 and 11 (FIT-54): `docs/exercise-progress.md`.

Production:
- app (Cloudflare Workers): `https://fitness-ai.mhmod-2004-2006.workers.dev`
- API (Render, `fitness-ai-api`): `https://fitness-ai-api-5te2.onrender.com`

## For each stage

Set the variables, for example for stage 2:

```bash
N=2; CUR=release/2-fit-49-backend; PREV=release/1-fit-26-tailwind; TREE=bb0d07e
```

### 1. Bring the branch up to date with main (stages 2–9)

After the previous stage is merged, `main` has a merge commit that this branch lacks. The strict check policy needs
it. Its tree equals the previous stage, so the update can't change this stage's content:

```bash
git fetch origin
git merge-base --is-ancestor "$PREV" origin/main || { echo "STOP: $PREV is not merged into main"; exit 1; }
[ "$(git rev-parse origin/main^{tree})" = "$(git rev-parse "$PREV^{tree}")" ] || { echo "STOP: main differs from $PREV"; exit 1; }
if ! git merge-base --is-ancestor origin/main "$CUR"; then
  OLD=$(git rev-parse "$CUR")
  NEW=$(git commit-tree "$CUR^{tree}" -p "$CUR" -p origin/main -m "Merge branch 'main' into $CUR")
  git update-ref "refs/heads/$CUR" "$NEW" "$OLD"
fi
git rev-parse --short "$CUR^{tree}"             # must equal TREE (stage 7: git rev-parse --short fit-45-release-readiness^{tree})
git log --oneline origin/main.."$CUR"           # only this stage's commit (and the update merge)
```

Stage 1 needs only `git fetch origin` and `git merge-base --is-ancestor origin/main "$CUR"` (true while `main` is
still `35a5773`).

### 2. Push and open the pull request

```bash
git push origin "$CUR"                          # a new branch: no force push, no remote URL change
```

Open `https://github.com/mahmodkhashan38-stack/Fitness_AI/compare/main...$CUR?expand=1` with base `main`. Use the
title from the table, and put in the body: the stage number, the Jira keys, "Deploys: …", and the stage's production
check (step 8). With the GitHub CLI, if installed:
`gh pr create --base main --head "$CUR" --title "<title>" --body "<body>"`.

### 3. Verify the required checks

All three required checks pass on the pull request's latest commit (`gh pr checks --required --watch`, or the
Checks tab). Any failure or cancellation: stop; fix on a new local commit only with a fresh verification, never by
re-running until green.

### 4. Record the rollback targets

Before merging, write down in the Jira comment for the stage:
- **Cloudflare:** Workers & Pages → `fitness-ai` → Deployments, the active version ID (every stage).
- **Render:** `fitness-ai-api` → Events, the live deploy and its commit (backend stages 2, 4 and 6).
- `git rev-parse origin/main` (the `main` commit before the merge).

### 5. Merge only after approval

Get the product owner's explicit approval for this stage, then click "Create a merge commit" (or
`gh pr merge "$CUR" --merge`). Don't delete the branch until stage 7 is verified.

Merge only through `release-stage.ps1` (it records the rollback targets first). If a pull request was merged
outside the script (for example with GitHub's merge button), the next run stops with "already merged" (before
Stage 10's fix: "main differs from the previous stage"). Then run the stage once with `-AfterMerge`: it never
pushes or merges; it proves that `origin/main` is exactly that pull request's merge of the verified release commit,
with the stage's tree, on top of the previous stage, with all 3 required checks passed; it asks for the rollback
targets as they were **before** the merge (Render: the deploy live before it; Cloudflare, for a frontend stage: the
version active before it) and then confirms the deployment and production health like a normal release.

### 6. Wait for the deployment

- **Every stage:** Cloudflare Workers Builds builds and deploys `main`. Wait until the new version is active (the
  deployment shows the merge commit).
- **Backend stages (2, 4, 6):** Render deploys because `backend/**` changed. Wait for "Deploy live" with the merge
  commit (a free instance may take a few minutes; the first request can be slow while it wakes).
- **Frontend stages (1, 3, 5, 7):** Render must not deploy (no `backend/**` change). If it does, check that the API
  still answers before going on.

### 7. Verify production health

```bash
curl -s -o /dev/null -w "%{http_code}\n" https://fitness-ai-api-5te2.onrender.com/api/health        # 200
curl -s https://fitness-ai.mhmod-2004-2006.workers.dev/api/health                                    # {"status":"ok",...}
curl -s https://fitness-ai.mhmod-2004-2006.workers.dev/ | grep -o 'assets/index-[A-Za-z0-9_-]*\.js'  # changes on frontend stages only
```

- **Backend stages:** the app's asset names are unchanged (FIT-26). In Render logs over 15 minutes: no `5xx`, no
  `GuardedWriteError`, no unexpected `429`.
- **Frontend stages:** a hard reload (or the update prompt) loads the new asset names, and the browser console shows
  no errors.

### 8. Verify the stage's features

Use a dedicated test account in a normal browser window, never real users' data. Check light and dark.

| # | Check |
|---|---|
| 1 | Dashboard, Workouts, Profile and the routine editor look unchanged in both themes; buttons, focus rings and dialogs render; no layout change. |
| 2 | In the current app, save a routine and open it again: unchanged. Existing routines with rep ranges still open and save. |
| 3 | Routine editor: a set takes exact reps (one field); save and reload: kept. An older routine with a range shows "Planned as 8–12 reps". |
| 4 | App unchanged. While signed in, `/api/users/me/workout-sessions/active` in the browser answers `204` (no content). |
| 5 | Start a workout from a routine; time a set; let the rest count; reload: timers right; log a set offline (DevTools offline), go online: "Saved"; finish: summary shown; the routine shows "Last performed". Then the physical-device rows 2–10 of QA report section 7. |
| 6 | App unchanged. While signed in, `/api/users/me/workout-sessions?status=completed` and `/api/users/me/workout-analytics/weekly?range=4` answer `200` with JSON. |
| 7 | History tab lists the stage-5 workout; details show sets, times and rest; Progress shows This week (so far), records and charts for 4/8/12 weeks and All time; delete a test workout: records update. Then all rows of QA report section 7. |

### 9. If anything fails: roll back and stop

- **Frontend stage:** Cloudflare → `fitness-ai` → Deployments → roll back to the recorded version.
- **Backend stage:** first roll back the app if a later frontend stage is live (it isn't in this order, because every
  backend stage comes before its frontend). Then Render → `fitness-ai-api` → Events → roll back to the recorded
  deploy.
- **No stage migrates data.** Never delete or rewrite stored workouts as part of a rollback. Workouts in progress stay
  on the device and the server.
- **`main` keeps the merge.** To undo it in code, open a revert pull request (`git revert -m 1 <merge>`) only after
  the rollback is live, and with approval.

### 10. Update Jira after production verification

Comment on each key below with: the PR number, the merge commit, the deploy IDs, the checks done and the rollback
targets. Transition only after the stage is verified in production.

| After stage | Jira |
|---|---|
| 1 | FIT-26 → Done. FIT-35–38 (already in production since PR #4): Done if their production check passes in the stage-1 review. |
| 2 | FIT-49: comment "backend live" (stays In Progress). |
| 3 | FIT-49 → Done (FIT-50 holds the contract phase). |
| 4 | FIT-39: comment "API live". |
| 5 | FIT-39, FIT-40, FIT-41 → Done after the physical-device rows 2–10 pass on iPhone and Android. |
| 6 | FIT-42, FIT-43, FIT-44: comment "API live". |
| 7 | FIT-42, FIT-43, FIT-44 → Done; FIT-45 → Done after the whole device checklist passes and no High or Highest bug is open; then the epic FIT-29 → Done. |
| 8 | FIT-52: comment "API live" with the `verify.ps1 -Stage 8` result (stays In Progress). |
| 9 | FIT-52 → Done after `verify.ps1 -Stage 9` and the FIT-52 device checklist pass; Android stays with FIT-53. |
| 10 | FIT-55: comment "API live" (stays In Progress until Stage 11 is verified). |
| 11 | FIT-55–57 → Done after production verification (done 23 Dec). FIT-58 and the epic FIT-54 → Done after the iPhone rows of the checklist in `docs/exercise-progress.md` section 6. Android stays with FIT-53. |

### After stage 7

- Add the real-stack CI job (`docs/ci.md`) in a separate pull request, `ci: real-stack job (FIT-45)`. It changes no
  deployed code: Cloudflare rebuilds an identical app, and Render doesn't deploy. Make the job required only after
  it has passed on GitHub a few times.
- Delete the merged `release/*` branches on GitHub.
- Monitor the per-IP rate limit as in QA report section 4.
