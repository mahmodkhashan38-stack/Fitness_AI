# Continuous integration (FIT-27)

Workflow: `.github/workflows/ci.yml`. It runs on every push to `main` and every pull request into `main`.

CI only checks. It has no secrets, read-only repository access, and never deploys. Deployment stays manual and two-stage (see `docs/fit-14-deployment-runbook.md`).

## Jobs

The three jobs run in parallel on `ubuntu-latest`. Each has a 15-minute limit. A newer push to the same branch or pull request cancels the older run.

| Job | Steps | Reproduce locally |
|---|---|---|
| `frontend` | `npm ci`, `lint`, `typecheck`, `test` (Vitest), `build`, `verify:pwa` | Same commands in the repository root |
| `backend` | `npm ci`, `lint`, `typecheck`, `test` (Vitest, throwaway MongoDB replica set), `build` | Same commands in `backend/` |
| `e2e` | `npm ci`, `npx playwright install --with-deps chromium`, `npx playwright test` | `npx playwright test` (set `CI=1` to match CI) |

- **Node.js:** each job reads `.node-version` (root) or `backend/.node-version`. Both pin Node 22, the version Render builds production with. Aligning local machines is a separate decision (see "Node.js version" below).
- **Backend database:** the tests start a real `mongod` through `mongodb-memory-server` (default MongoDB 8.2.6 in v11.3.0). The binary is downloaded on the first run and cached under `.cache/mongodb-binaries`. The cache key is the backend lockfile.
- **Known issue on Windows (27 Nov 2026, FIT-33):** every backend test file starts its own replica set in `beforeAll`, and Vitest runs the files in parallel.
  - On the Windows development machine, the default parallel run failed while the test databases were starting. CI (Linux) and the Linux container run in parallel without failures.
  - Workaround for local Windows runs: `npx vitest run --maxWorkers=1 --no-file-parallelism` in `backend/` (683/683 passed). This changes only scheduling: every test and assertion runs unchanged, and no timeout is raised.
  - The root cause is not yet diagnosed. Next step: capture the first error of a default Windows run (`npm test`), e.g. a `mongod` launch timeout or a port or file lock. Then decide between a fix in `tests/support/mongo.ts` and a documented worker limit for Windows.
- **Playwright:**
  - The tests start their own preview server (production build) and dev server, with a mocked API. No backend or credentials are needed.
  - In CI, `.only` is forbidden, servers are never reused and the reporter is `list`.
  - **There are no retries** (`retries: 0`, locally and in CI). A flaky test fails the run.
  - On failure, `test-results/` (traces, screenshots, error context) is uploaded as the `playwright-test-results` artifact and kept for 7 days.
- **Expected counts at FIT-32:**
  - Frontend: 780 tests.
  - Backend: 646 tests.
  - Playwright: 217 passed (216 plus the `dev-warm-up` setup step) and 48 skipped. The skips are expected: each test opts out of the device projects it doesn't cover.
- **Third-party actions** are pinned to full commit SHAs, with the tag in a comment. To update one, resolve the new tag with `git ls-remote --tags https://github.com/<owner>/<action>`.

## Required checks and branch protection (enabled 27 Nov 2026)

Enabled as the repository ruleset **Protect main** (id 28240258), verified through the GitHub API. The steps below are kept for reference, e.g. to recreate the ruleset. This is a repository setting, which the owner changes.

1. GitHub → repository **Settings → Rules → Rulesets → New ruleset → New branch ruleset**.
2. Name: `main`. Enforcement status: **Active**. Bypass list: empty. Optionally add the owner, which allows emergency pushes but weakens the rule.
3. **Target branches → Add target → Include default branch** (`main`).
4. Enable these rules:
   - **Restrict deletions**
   - **Block force pushes**
   - **Require a pull request before merging.** Required approvals: 0 (single developer). This makes `main` PR-only: direct pushes are refused.
   - **Require status checks to pass:**
     - Add `Frontend (lint, typecheck, unit tests, build, PWA)`, `Backend (lint, typecheck, tests, build)` and `End-to-end (Playwright, Chromium)`.
     - Choose them from the list GitHub offers after the first run.
     - Enable **Require branches to be up to date before merging**.
5. **Create.**

Consequences:
- Every change reaches `main` through a pull request. Merging the pull request is what triggers the automatic deployments described next.
- If you rename a job, update its name in the ruleset.

## Deployment triggers (check before any push)

Pushing to `main` can deploy production. CI does not cause this; the hosts' own Git integrations do (`docs/fit-14-deployment-runbook.md`).

| Host | Trigger | Effect |
|---|---|---|
| Render (API) | Auto-Deploy **On Commit** to `main`, build filter `backend/**` (`render.yaml`) | Any commit on `main` that changes `backend/**` redeploys the API |
| Cloudflare Workers Builds (app) | Production branch `main` (dashboard: Settings → Builds) | Every push to `main` rebuilds and deploys the frontend |

`main` is PR-only, so production deploys happen when a pull request is merged, not when a branch is pushed.

Before pushing or merging:
- Check which commits and paths the pull request brings to `main` (`git log origin/main..<branch> --stat`). A change under `backend/**` redeploys the API.
- Pushing a branch and opening a pull request runs CI without deploying. Render only deploys `main`.
- Check the Cloudflare dashboard's non-production branch build setting first: if preview builds are on, a branch push only creates a preview version, not a production deployment.

## Real-stack checks (FIT-45)

`npm run test:real-stack` runs the browser lifecycle of Workout Management against the real stack, with no API mocks
(`playwright.real-stack.config.ts`, `e2e-real-stack/`):
- the production frontend build served by `wrangler dev` (the real Worker: static assets plus the `/api` proxy with
  its shared secret)
- the compiled API (`node backend/dist/server.js`)
- a throwaway single-node MongoDB replica set (mongodb-memory-server, from `backend/node_modules`)

Global setup builds both sides, starts the three processes on local ports (API 3101, app 8788) and stops them after the
run. Every value is local and generated per run: a random proxy secret, `localhost` origins, a database that is
deleted afterwards. The API gets an explicit environment (no `.env` is read), the build has no API wake URL, and the
test aborts and fails on any request to a host other than `localhost`, so production can't be reached.

The test registers a new account per browser project and covers registration and sign-in, a custom exercise, a
routine created and edited, starting and resuming a workout (reload mid-rest), a timed set, an offline set synced
later, finishing, history and details, records and weekly analytics, deleting a workout with recalculated records,
and account deletion (checked in the database: no user, session, profile, custom exercise, routine or workout left).

Requirements: a MongoDB binary (mongodb-memory-server downloads one on first use; set `MONGOMS_SYSTEM_BINARY` to use a
local `mongod`), Chromium for Playwright, and the root and backend dependencies installed.

**CI job (to add by hand, FIT-45):** the assistant's tools can't change workflow files, so the job is not in
`.github/workflows/ci.yml` yet. Add it in its own pull request after release stage 7, so `npm run test:real-stack`
exists on `main`:

- **Placement:** at the end of `.github/workflows/ci.yml`, after the last step of the `e2e` job (its "Upload
  traces and screenshots" step). Leave one blank line, then paste the block as is; it starts with two spaces (`  real-stack:`),
  the same indentation as `frontend:`, `backend:` and `e2e:`. Change nothing else in the file.
- **Isolation:** the job has no `secrets` and no `environment`. It inherits the workflow's `permissions: contents: read`.
  It builds and serves everything on localhost, with a database created for the run and deleted afterwards. The proxy
  secret is random for each run.
- **Validation:**
  1. Run `npx --yes actionlint .github/workflows/ci.yml` (or the actionlint binary); it should report nothing. Then run
     `git diff .github/workflows/ci.yml`; it should add only this block. FIT-45 checked the complete file with
     actionlint 1.7.12: no findings.
  2. On the pull request: the new check `Real stack (Playwright, Worker, API, MongoDB)` runs next to the three
     required ones and passes, with `2 passed` in its log.
  3. Make it a required check in the "Protect main" ruleset only after it has passed on a few pull requests.

```yaml
  real-stack:
    # FIT-45: the browser lifecycle against the real frontend build, Worker (wrangler dev), API and a
    # throwaway MongoDB replica set. Local values only; no production access.
    name: Real stack (Playwright, Worker, API, MongoDB)
    runs-on: ubuntu-latest
    timeout-minutes: 20
    env:
      MONGOMS_DOWNLOAD_DIR: ${{ github.workspace }}/.cache/mongodb-binaries
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          persist-credentials: false
      - uses: actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1 # v7.1.0
        with:
          node-version-file: .node-version
          cache: npm
          cache-dependency-path: |
            package-lock.json
            backend/package-lock.json
      - uses: actions/cache@55cc8345863c7cc4c66a329aec7e433d2d1c52a9 # v6.1.0
        with:
          path: ${{ github.workspace }}/.cache/mongodb-binaries
          key: mongodb-binaries-${{ runner.os }}-${{ hashFiles('backend/package-lock.json') }}
      - run: npm ci
      - run: npm ci
        working-directory: backend
      - run: npx playwright install --with-deps chromium
      - run: npm run test:real-stack
      - name: Upload traces
        if: failure()
        uses: actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9 # v7.0.2
        with:
          name: real-stack-test-results
          path: test-results/
          retention-days: 7
          if-no-files-found: ignore
```

The API allows 120 requests a minute per IP. Both browser projects run from 127.0.0.1, so the second waits for a fresh
rate-limit window instead of failing on 429.

## npm install scripts (reviewed, nothing approved)

npm 11 warns about dependencies whose install scripts aren't listed in `allowScripts`. npm 12 will skip them. CI runs npm 10 (bundled with Node 22), which doesn't warn.

Review of 27 Nov 2026 (no approvals, no npm configuration changed):

| Package | Where | Script | What it does | If skipped |
|---|---|---|---|---|
| `esbuild` 0.28.2 | root, dev (Vite, Wrangler) | `postinstall: node install.js` | Checks that the platform package (`@esbuild/<os>-<arch>`, an optional dependency) is installed and runs it to validate its version. Reinstalls it with npm or downloads it from `registry.npmjs.org` only if it is missing. May replace the JS shim with the native binary for speed. | Works when the optional platform package was installed (normal `npm ci`). The JS shim finds it at run time. |
| `workerd` 1.20261118.1 | root, dev (Wrangler, Miniflare) | `postinstall: node install.js` | Same pattern for `@cloudflare/workerd-<os>-<arch>`. | Same as esbuild. |
| `fsevents` 2.3.3 | root, dev, optional | install script | macOS file watching only | Not installed on Windows or Linux |
| `argon2` 0.45.2 | **backend, production** | `install: node-gyp-build` | Uses a bundled prebuild (`win32-x64`, `linux-x64`, `darwin-arm64`, …). Compiles with node-gyp only if no prebuild matches. | `node-gyp-build` also loads the prebuild at run time, so it should work on Windows, Linux CI and Render. **Verify it before npm 12.** |

Tracked in FIT-47. Before any change (each needs the product owner's approval, and `npm approve-scripts` edits `package.json`):
- Read `npm approve-scripts --allow-scripts-pending`.
- Approve only the packages above, pinned to exact versions. Deny anything else.
- Verify `npm ci --strict-allow-scripts` on Windows, in CI and on Render.

## Node.js version

| Environment | Version |
|---|---|
| CI and Render production | Node 22 (`.node-version`) |
| Developer machine (Windows) | Node 26.13.1, npm 11.20.0 |

Node 22 support ends 30 Apr 2027. The work is in FIT-47 (due 31 Mar 2027): pick one LTS version for all environments, confirm Render supports it, then change both `.node-version` files, a root `engines` field and CI together. Until then, run local checks on Node 22 when a result must match CI exactly.
