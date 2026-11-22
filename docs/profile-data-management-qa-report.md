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
