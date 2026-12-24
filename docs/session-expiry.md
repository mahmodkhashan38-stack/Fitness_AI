# Session expiry and the stored workout (FIT-51)

Platform Hardening milestone, follow-up from the FIT-45 security review.

## 1. Problem

The active workout is kept in `localStorage` under a key for its user (FIT-40), so a refresh, a closed app or a
lost connection never loses sets. Before FIT-51:

| # | Finding | Effect |
|---|---|---|
| R1 | Reopened offline, the app offered "Continue workout" for the only stored copy without knowing whose session was valid | Anyone opening the app offline in the same browser profile could see and change the workout, also after the session had expired or been ended |
| R2 | Signing out removed **every** stored workout | User B signing out deleted user A's unsent sets |
| R3 | A `401` during a workout was retried for ever, with no change in the app | The user kept logging sets that could never be sent, and was never asked to sign in again |
| R4 | `SESSION_NOT_FOUND` removed the stored copy | After a sign-in as someone else in another tab (the cookie is shared), the server answered for that account: user A's workout copy was deleted |
| R5 | At start-up, a different active workout replaced the stored copy without checking the account | In the same tab situation, another account's workout could be filed under user A's key |
| R6 | `WorkoutSync` started sending from its constructor | React can build a provider and discard it (a lazy route suspending): the discarded instance sent a duplicate save and kept retry timers |

R1 was the accepted risk of FIT-45. R2 to R6 were found while working on it (systematic review of the auth and
sync lifecycle, then reproduced in tests before fixing).

## 2. Threat model

- **Asset:** an unsent or in-progress workout (exercise names, weights, reps, times, notes). Health-adjacent,
  not credentials.
- **Who:** another person using the **same device and browser profile** (a shared family PC, a borrowed phone)
  while the owner's session is expired or ended, or after another account signed in.
- **Out of scope:** someone with the browser's developer tools or the device's disk. `localStorage` is readable by
  anyone with the browser profile; no client-side scheme fixes that without a key that leaves the device. FIT-51
  hides the data in the app and never deletes it, it does not make storage secret.
- **Server:** every API request is authorised from the HttpOnly session cookie; an expired or ended session gets
  `401`. Nothing on the client can grant access to server data.

Why not encrypt the copy (option 2 of the ticket)? A key held by the server cannot unlock the copy offline, which is
exactly when it is needed, and a key kept on the device sits next to the data it protects. That would add custom
key handling for no real gain, so the ticket's option 1 is used: verification before showing, never deletion.

## 3. Design

- **Session end from the API (backend, Stage 12):** `register`, `login` and `GET /auth/me` also return
  `session: { expiresAt }`, the stored fixed expiry (14 days; checking the session does not extend it). Additive:
  the `user` object is unchanged.
- **Verified session record (`session-lease.ts`):** after each confirmation the app stores
  `fitness-ai:verified-session:v1` = `{ userId, verifiedAt, expiresAt }`: an account id and two times, no token or
  personal data. A `401` from `/auth/me`, sign-out, "sign out everywhere" and account deletion remove it.
- **Offline access rule:** the stored workout may be continued while the session can't be checked only when it
  belongs to the user in that record, the device time is within **12 hours** of the confirmation, before the
  session's own end minus 5 minutes (clock drift), and the clock hasn't moved back. Otherwise the copy is
  **locked**: the "can't reach" page says only "A workout is saved on this device. Sign in again once you're back
  online to continue it. It stays saved until then." — no name, no times, no button.
- **Sign-out** removes only the signed-out user's copy (R2).
- **Expiry while signed in (R3):** a `401` from a save makes the app check the session once; the check answers
  `401`, the login page opens (with a neutral note that a workout is saved on this device) and the copy stays.
  After the same user signs in, the workout resumes and the changes are sent once (revision-checked saves; a
  completion is queued with its revision).
- **Other accounts (R4, R5):** a `SESSION_NOT_FOUND` removes the copy, and a different active workout replaces it,
  only after `GET /auth/me` confirms the same user. Otherwise the copy is kept and the app re-checks the session.
  Another tab signing in as someone else or signing out changes the verified-session record; the `storage` event
  makes every other tab check the session at once.
- **Discarded renders (R6):** sending starts in `start()`, called from the provider's effect.
- **Age limit:** a copy with **nothing left to send** is removed after 30 days without change (the server has all of
  it). A copy with unsent changes is never removed by age: only its own user's discard or sign-out removes it. The
  ticket leaves the exact limit for unsent copies to the product owner; until decided there is none.

## 4. Residual risks (accepted, documented)

- Within the 12-hour window after the last confirmation, a session ended elsewhere (sign out everywhere on another
  device) is not known offline; the stored workout stays continuable on this device until the window ends or the
  app is online. The same applies to a device clock moved forward or back within the 5-minute tolerance.
- The record and the copy are readable with developer tools on the same browser profile (section 2).
- A tab switching accounts between `/auth/me` and the next workout request (milliseconds) is caught by the next
  check; no other account's data can be read or changed on the server.

## 5. Verification

- Backend: `tests/auth.test.ts` (expiry returned on register, login and `/me`; not extended by checks; no token
  in responses), existing expiry and `401` tests.
- Frontend unit: `session-lease.test.ts` (none / allowed / locked: expired, too old, clock moved back, signed out,
  other user), `session-store.test.ts` (per-user removal, age limit never touching unsent copies),
  `workout-sync.test.ts` (401 keeps data and asks once; exactly-once after signing in; `SESSION_NOT_FOUND` from
  another account; never-started instance), `AuthProvider.test.tsx` (record on confirmation, kept copy on `401`,
  per-user sign-out and deletion, other tab signing in), `auth.test.ts` (expiry parsing, older API).
- Playwright (`e2e/session-expiry.spec.ts`): expiry online mid-workout, expiry offline, a valid session offline
  (FIT-40 still works), another account on the same browser, another tab signing in as someone else.
- Real stack (`e2e-real-stack/exercise-progress.spec.ts`, FIT-51 step): the real API's expiry, a session ended
  elsewhere mid-workout, login page, sign-in, the set reaches the database once.

## 6. Release (backend first) and rollback

| Stage | Branch | Contents |
|---|---|---|
| 12 | `release/12-fit-51-backend` | the API returns `session.expiresAt` |
| 13 | `release/13-fit-51-frontend` | the app's FIT-51 behaviour, tests, docs (with the FIT-54 release record) |

Compatibility: the new app works with the previous API (no expiry: the 12-hour limit alone); the previous app
ignores the new field. Rollback: Stage 13 → Cloudflare version recorded before it; Stage 12 → Render deploy
recorded before it. No data migration; the new `localStorage` record is ignored by the previous app.

Production verification: `verify.ps1 -Stage 12` and `-Stage 13` (dedicated test account, test data removed).

Manual device checks after Stage 13 (iPhone Safari and installed app, Windows Chrome; Android in FIT-53):

1. Start a workout, log a set, turn on airplane mode, close and reopen the app: "Continue workout" works.
2. Sign out with no unsent changes; sign in as a second test account on the same browser: no workout shown.
3. Expired session (sign out everywhere from another device during a workout): logging a set leads to the login
   page with "A workout is saved on this device"; signing in again continues it and the set is in History once.
