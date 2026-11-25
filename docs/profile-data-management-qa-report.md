# Data management, profile images and account deletion: QA report

Status: implemented and verified locally (before FIT-17). **Not deployed.** Builds on FIT-16; release
FIT-16 first, then this as its own two-stage release.

## 1. Audit: can every piece of user data be managed?

Pages with user data: registration, onboarding and the Profile page. Dashboard, Workouts, Nutrition,
Progress, AI Coach and Settings are still placeholders without user data.

| Data | Add / set | View | Edit / replace | Clear / delete | Before | Now |
|---|---|---|---|---|---|---|
| Name | Registration | Profile | Personal Information | Required (account deletion) | ✓ | ✓ |
| Email | Registration | Profile | — | Required (account deletion) | Can't change | Unchanged (email change not chosen) |
| Password | Registration | — | Security (FIT-16) | Required (account deletion) | ✓ | ✓ |
| Sex, birth year, height, weight | Registration / onboarding | Profile | Body Information | Required | ✓ | ✓ |
| Main goal, training days | Registration / onboarding | Profile | Goals / Training cards | Required | ✓ | ✓ |
| Experience level | Optional | Profile, header badge | Training card | "Not set" | ✓ | ✓ |
| Weight entries | Weight History, Body card | Chart and list | Inline edit | Delete with confirmation | ✓ | ✓ |
| Sessions | Login | Security | — | Sign out one, log out everywhere | ✓ | ✓ |
| Theme | Account Settings | ✓ | ✓ | "System" | ✓ (per device) | ✓ |
| **Profile photo** | — | Silhouette only | — | — | **Missing** | Upload, crop, replace, remove |
| **Cover image** | — | Built-in default | — | — | **Missing** | Upload, crop, replace, remove |
| **Whole account** | Registration | — | — | — | **No way to delete** | Delete account (password) |

Required fields can be changed but not emptied, because login and onboarding depend on them; deleting the
account removes them.

## 2. Profile images

**Storage:** Cloudinary Free, assets of type `authenticated` (changed from Cloudflare R2, which needs a payment method).

**Upload**
- The user chooses a JPG, PNG or WebP file.
- The browser checks its type and size (at most 10 MB) and that it is large enough (photo 128 × 128, cover 600 × 200).
- The user positions it in a frame of the final shape: drag or arrow keys, plus a zoom slider, buttons and +/− keys.
- The original file is sent with the crop as fractions: `PUT /api/users/me/images/{avatar|cover}?x=&y=&w=&h=`. Progress is shown, then "Processing…". The upload can be cancelled.

**Server**
- Refuses other `Content-Type`s (415) and bodies over 10 MB (413), whether declared or streamed.
- Checks the real format from the first bytes, so the file name or declared type is not trusted.
- Decodes with a 50-megapixel limit, which stops decompression bombs.
- Applies the camera orientation, crops, and resizes: photo 512 × 512, cover 1800 × 600.
- Re-encodes as WebP, which drops all metadata (GPS, camera details).
- Uploads the result to Cloudinary with a signed Upload API request, as an `authenticated` asset with the public ID `users/<user id>/<kind>-<random>` (never overwriting).
- Points the user at the new key, then deletes the replaced file. The update returns the previous key atomically, so two uploads racing each other leave nothing behind.

**Display**
- The user payload has `avatarUrl` / `coverUrl`: either `null` or a same-origin path `/api/users/me/images/<kind>?v=<random>`.
- The URL changes with every upload. Responses are `private, max-age=31536000, immutable`; an old URL answers 404.
- The photo is shown in the header and the account menu, the cover as the banner.
- If an image fails to load, the default shows.

**Remove:** asks first ("Remove your profile photo?"), then clears the reference and deletes the file. Removing again is harmless.

**Security**
- No route takes a user id, so a user can only read or change their own images.
- A session is required (401 otherwise), and uploads need an allowed Origin (CSRF).
- Uploads are limited to 20 per 15 minutes per user.
- Cloudinary serves an `authenticated` asset only to a URL signed with the API secret. The API builds that URL, fetches the image and serves it itself, so the browser never sees a Cloudinary URL, public ID, signature or credential. A free-plan signed URL never expires, which is why it never leaves the server.
- The cloud name, API key and API secret exist only in the API's environment on Render.
- Image files never go to MongoDB or the Render filesystem.

### Why Cloudinary Free (and its limits)

| | Free plan |
|---|---|
| Sign-up | No credit card or other payment details |
| Allowance | 25 credits per rolling 30 days, shared: 1 credit = 1 GB storage, 1 GB bandwidth or 1,000 transformations |
| Admin API | 500 calls per hour (used once per account deletion) |
| Upload API | Not rate-limited (uploads and `destroy`) |
| Private delivery | `authenticated` assets with signed URLs: available on the free plan. Expiring tokens and cookies are paid features, so not used |

Each user stores about 0.2 MB (photo plus cover, WebP), and the app creates no Cloudinary transformations.
Nearly all credits therefore go to bandwidth: the API fetches an image from Cloudinary each time a browser
doesn't have it cached, and browsers keep each image for a year. With no payment method on file nothing
can be charged. If the allowance were exceeded, Cloudinary could restrict the account: uploads or image
loads would fail, and the app would say "Photos can’t be saved right now" and show the default pictures.
Usage is visible in the Cloudinary console.

## 3. Account deletion

**Where:** the Security card → *Delete account* opens a confirmation dialog that asks for the password. Cancel, Escape and closing the dialog change nothing.

**API:** `DELETE /api/users/me` with `{ "password" }`:
- A wrong password returns 400 with `fields.password`. Wrong attempts are limited to 5 failures per 15 minutes per user.
- On success it deletes the user, fitness profile, weight history and every session in one transaction, then every image under the user's prefix (one Admin API call per few images).
- It answers 204 and clears the cookie.
- If storage is unavailable at that moment, the account is still deleted, and the leftover prefix is logged for cleanup.

**Afterwards:** the app opens the login page with "Your account and all its data were deleted." The email address can be used again.

## 4. Tests

| Suite | Result |
|---|---|
| Backend (Vitest, MongoDB replica set) | 470 passed (+56). Format sniffing, crop parsing, processing for all three formats (sizes, chosen area, EXIF orientation, metadata removed, unreadable, decompression bomb, too small); Cloudinary signatures against Cloudinary's published examples (Upload API and delivery URL), signed `authenticated` upload (secret never on the wire, a non-authenticated result refused), signed delivery reads (404 → null), signed `destroy` ("not found" is fine), Admin API prefix deletion following partial results, failures → 503, unsafe keys refused; upload, view, replace, remove, independence of the photo and cover, persistence across login, 415/400/413 (declared and chunked), storage failures, 503 without storage; 401, cross-user isolation, CSRF 403, upload rate limit; account deletion (everything gone, other device signed out, others untouched, email reusable, wrong password, rate limit, storage failure logged); configuration (Cloudinary required in production, all-or-nothing, stand-in origins refused in production). The signatures were also compared with the official Cloudinary Node SDK (outside the repo): identical. |
| Frontend + Worker (Vitest) | 716 passed (+33). Crop geometry; upload service (headers, crop, progress, errors, cancel, payload check); user parser (only the API's image paths); dialog flows (crop with keyboard and zoom, progress, success, failure keeps the crop, cancel, remove with confirmation, cover 3:1, too small); delete-account dialog; login confirmation; provider (`showUpdatedUser`, `deleteAccount`); Worker 10 MB route limit; CSP `img-src 'self' data: blob:`. |
| Playwright (`npm run test:e2e`) | 178 passed, 38 skipped by design. New `profile-images.spec.ts`: native dialog, file picker, pointer drag and keyboard crop, upload, reload, account menu, replace, remove, cover, invalid files, progress and failure, account deletion. Overflow at 320–1440 px, light and dark: header with photo and cover and the longest name, both crop dialogs, remove confirmation, delete-account dialog with an error. |
| Real stack (Worker → API → replica set → local Cloudinary stand-in that checks every upload, delete, Admin API and delivery signature) | 42/42 (`media_e2e.py`). Upload of a rotated JPEG with EXIF (512 × 512 WebP, metadata gone, orientation and area right), every stored image `authenticated`, all signatures accepted, the browser never contacted the storage, replace (old asset deleted, old URL 404), cover, persistence on another device, server refusals through the Worker (GIF, fake PNG, 10 MB, too small, foreign origin, no session), another user can't read or remove the images, removal, account deletion (database and storage cleared, other user kept, other device signed out); axe with no violations on the profile with and without images (light and dark), both crop dialogs, the remove confirmation and the delete dialog; no overflow at 320 px. |
| Compatibility (rerun with Cloudinary) | FIT-16 production bundle (`index-BJzMZ2Up.js`) against the new API: FIT-16 suite 22/22, and a user with a photo edited from the old app keeps the photo (5/5). FIT-15 bundle: 9/9. New frontend regression: FIT-16 22/22, FIT-15 9/9, FIT-14 61/61, FIT-12 42/42, FIT-13 38/38, auth resilience 17/17. |
| Rollback drill (rerun with Cloudinary) | 10/10. New API, then the FIT-16 API (users with a photo load; name, password and profile changes, logout and login work), then the new API again (photo reference and file intact, deletion works). |
| Lint, typecheck, builds | Pass (frontend incl. PWA verification; backend). New frontend bundle `index-CXd3Ru4H.js`. The stage-1 commit builds byte-for-byte the FIT-16 app (`index-BJzMZ2Up.js`). |

## 5. Deployment (after FIT-16 is live)

Before stage 1, set up Cloudinary (you do this; I can't):

1. **Sign up** at cloudinary.com for the **Free** plan (Google, GitHub or email). Don't enter payment details; none are asked for.
2. In the console, find the **cloud name**, **API key** and **API secret** (shown with the product environment's API keys). No other console setting is needed: the app uploads every image as `authenticated` itself.
3. In **Render** → the API service → Environment, add `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`. The FIT-16 API ignores them. Enter them only in the dashboard: never in a command, a commit or a `VITE_*` variable.

| Stage | Commit | Render | Cloudflare |
|---|---|---|---|
| 1 | `feat(api): profile photo, cover and account deletion` (only `backend/**`) | Deploys. Without the Cloudinary variables the new API refuses to start, and Render keeps the previous deploy | Rebuilds an identical app |
| 2 | `feat(web): … [skip render]` | Skipped | New app and Worker (10 MB upload route, CSP `blob:`) |

After stage 2, upload a photo once with your own account. That is the first real Cloudinary call. Then check in
the Cloudinary console (Media Library) that the asset's delivery type is *Authenticated*, and that its public
URL doesn't open (401).

Stage-1 checks that need no account (send them without a body):
- `PUT /api/users/me/images/avatar` without a session returns `401`; the FIT-16 API returns `404`.
- `DELETE /api/users/me` without a session returns `401`; the FIT-16 API returns `404`.
- The Render log shows "API listening" with no configuration error.

**Rollback:** frontend first (the FIT-16 app ignores the new fields). Rolling the API back to FIT-16 is safe: existing users load, and image references stay in the database for when the new API returns (drill above). While the API is rolled back, nobody can change images or delete accounts.

## 6. Known limitations

- Real devices (iPhone Safari, Android) not tested; Chromium emulation only (FIT-17).
- HEIC photos (iPhone default when sharing as the original) aren't accepted. Most share sheets convert to JPG; the app says which formats work.
- A browser keeps a viewed image in its private cache after logout (versioned URL, only on that device).
- If Cloudinary fails exactly while a replaced image or a deleted account's images are being removed, the files stay in Cloudinary. Nobody can reach them, and their keys are logged for manual cleanup; there is no automatic sweep.
- Uploads are processed on the API (about 0.5 s and +80 MB memory for a 50-megapixel photo, one at a time).
- Email can't be changed yet (not chosen); "clear all weight history" not added (not chosen).
- In this environment Playwright used the locally installed Chromium (browser download blocked), and Cloudinary was replaced by a local stand-in that checks the same signatures (they also match the official SDK's). The first upload in production is the first call to the real Cloudinary.
- Cloudinary is a third party that stores the photos (as a processor). The images can't be viewed without the API secret, but whoever holds the Cloudinary account can see them in its console.
- The free allowance is shared with anything else in the same Cloudinary account; use a dedicated account for Fitness AI.

## 7. Hardening after the production audit

**H1 – upload concurrency.** `backend/src/images/upload-gate.ts`, wired in `routes/profile-images.ts`.
- Per API instance, one upload is processed at a time and up to 4 more wait (at most 10 s each).
- Anything beyond that gets 503 `IMAGE_UPLOADS_BUSY` with `Retry-After: 10`. It is refused before its body is read.
- The slot is taken after authentication, the per-user rate limit and the header checks. It is released when the response closes: success, every error, timeout, or the client disconnecting (also while waiting).
- Each refusal is logged as `Image upload refused: uploads busy` with its reason (`queue_full` or `queue_timeout`).
- Measured locally with 19 parallel 48-megapixel uploads from one account: peak API memory was 580–646 MB before, about 400 MB with 2 at a time, and about 305 MB with 1 at a time (5 processed, 14 refused).

**M1 – failed upload clean-up.** In `images/storage.ts`, when an upload fails after Cloudinary may have created the asset, only the requested public ID is deleted. That covers a 2xx answer that fails validation, an unreadable answer, a timeout, a network error or a 5xx.
- The requested ID is new and random, so it can never be an existing image.
- A 4xx means Cloudinary created nothing, so nothing is deleted.
- The outcome is logged with the original failure as `cleanup`: `deleted`, `not_found`, `failed` (with `cleanupCategory`) or `skipped`.
- Existing assets are never listed or deleted automatically.

**M2 – cover framing.** The profile banner is now always 3:1, the shape of the cover crop, so every screen shows exactly the chosen area.

### H2 – how replace, remove and account deletion clean up

| Action | Cloudinary call | Needs |
|---|---|---|
| Replace a photo or cover | Upload API `POST /image/destroy` (signed; the old public ID, `type=authenticated`, `invalidate=true`), after the user points to the new image | The key may delete via the Upload API |
| Remove a photo or cover | Same `destroy`, after the reference is cleared | Same |
| Failed upload (M1) | Same `destroy`, only for the new public ID | Same |
| Delete account | Admin API `DELETE /resources/image/authenticated?prefix=users/<id>/` (Basic auth), after the database transaction | The key may use the Admin API (500 calls/hour on the free plan) |

A failure never blocks the user's action. It is logged: `Could not delete a replaced profile image; it is orphaned in storage` or `Account deleted, but its profile images could not be removed from storage`, with `category` and `httpStatus`.

**Safe production verification.** Read-only steps first. The steps that change anything use only your own account, and only through the app.

1. **Credentials** (read-only, 1 Admin API call): run the ping from the investigation notes; it should print 200.
2. **Inventory** (read-only): list the stored assets and compare with the references in MongoDB. Read the secret with `Read-Host -AsSecureString` as in the ping:
   `GET https://api.cloudinary.com/v1_1/<cloud>/resources/image/authenticated?prefix=users/&max_results=500` (Basic auth).
   The number of `resources` should equal the count from Atlas: `users` with `avatar` plus `users` with `cover`. Extra IDs are orphans; their names say which user and kind. Delete them only by hand, after checking.
3. **Replace or remove** (your own account): note your own IDs from step 2, then replace your avatar in the app and list again. The old ID must be gone and exactly one new ID present. Render logs must show no `Could not delete a replaced profile image`.
4. **Account deletion** (Admin API delete): this can't be checked without deleting an account. If you decide to, create a throwaway account yourself, upload a photo, and delete the account in the app. Then list `prefix=users/<its id>/`, which must be empty, and check that Render logs show no `could not be removed from storage`.

## 8. Installed iPhone app: "Can’t reach Fitness AI"

### What was measured in production (25 Nov 2026)

| Request | Result |
| --- | --- |
| App → Worker → Render, with the free instance spun down: 12 requests over 2 minutes, then 14 over 4 minutes | Every one answered within about 150 ms: Worker `503 UPSTREAM_UNAVAILABLE`, `Retry-After: 30`. The instance did **not** start. |
| Browser → Render host directly (page load) | Render's "Application loading" page (503). The API was up about 20 s later. |
| Browser → Render host directly, a second time | A Cloudflare "Just a moment…" challenge (429). It was not solved. |
| Browser → Render host, `fetch(no-cors)` from another page | The API was up about 20 s later (uptime confirmed through the Worker). |

### Root causes

1. **The sleeping API can't be woken through the Worker (confirmed).** This is the main cause.
   - After 15 idle minutes, every request the installed app makes goes through the Worker, gets an HTML error at once, and never starts the instance.
   - The app therefore stayed unavailable until something else woke the API, whatever the network (Wi-Fi or 5G).
   - Why Render ignores these requests is not documented. Render's docs only promise a loading page "to connecting browsers", and its host sits behind Cloudflare bot protection.
2. **Try again was hidden for 30 s after every failure (confirmed in code).** The same 30 s also blocked the online and foreground re-checks. Pressing it could not have helped anyway, because of cause 1.
3. **Unreliable lifecycle events and suspended requests in an installed iOS app.** iOS suspends a backgrounded web app's timers and requests. A session check cut off this way could hang until its 70 s timeout. `visibilitychange` was the only foreground signal used. This is from the code and WebKit behaviour; it was not reproduced on a phone.
4. **Status text hid the actual problem.** Every failure except a 429 showed "Can’t reach Fitness AI", so a server waking up looked like a network problem.

The service worker is not involved: it precaches only the app shell and never caches `/api`.

### Changes

**Wake-up**
- When the Worker reports `UPSTREAM_UNAVAILABLE`, the browser sends one request straight to the API host's public health check: `VITE_API_WAKE_URL`, the only route the API serves without the Worker's secret.
- The request is `no-cors`, carries no credentials and no referrer, and the response is never read.
- At most one is sent every 30 s, and none for offline errors, 429s or API errors. The CSP `connect-src` allows exactly that origin.

**Worker**
- Render's loading page (HTML 502/503) now gets `Retry-After: 10`, so the app notices within about 10 s that the API is up.
- Edge challenges (403/429 or `cf-mitigated: challenge`) keep `Retry-After: 30`.
- The log now includes `kind` (`edge_challenge` or `not_serving`) and `cfMitigated`.

**Session checks**
- **Try again** is always available, except during the API's own rate limit (429). It shows "Checking…", never runs two checks at once, and leaves at least 2 s between checks.
- Foreground re-checks now use `pageshow` and `focus` as well as `visibilitychange`, plus `online`. They are combined, so returning to the app sends at most one request every 3 s, never before Retry-After.
- A check still running 10 s or more when the app returns is restarted instead of waiting for its timeout.
- No automatic checks run while the app is in the background.

**Status shown**
- The screen now says which case applies:
  - "Waking up Fitness AI…"
  - "taking longer than usual" (after 3 minutes)
  - "Can’t reach Fitness AI" (no connection)
  - "You’re offline"
  - "taking too long to respond" (timeout)
  - "having a problem" (5xx)
  - "busy" (429)
- It also shows a countdown to the next automatic check. The countdown is not announced by screen readers.
- Security is unchanged: a failed check never shows account data, never logs the user out, and a 401 still signs out.

### Remaining limitations

- **The wake-up depends on Render and Cloudflare behaviour we don't control.** It worked in production but not every time a page was loaded: one load got a bot challenge. If a challenge blocks the wake request, the app keeps checking every 10–30 s and says so after 3 minutes, but it can't wake the API by itself.
- **Option: never let the API sleep.** A Cloudflare Cron Trigger could call `/api/health` every 10 minutes. It is free on Cloudflare, but the API would then run around the clock: about 720–744 of the 750 free Render instance-hours a month. It would leave nothing for other free Render services in the same workspace, and Render may suspend them all once the hours run out. Not implemented; it is your decision.
- **Cold start delay remains.** After a long idle period the first visit still waits for Render to start, about 20–60 s.
- **Not tested on a physical iPhone.** iOS behaviour was covered with simulated lifecycle events (`pageshow`, `visibilitychange`, `online`, offline) in Chromium and jsdom.
