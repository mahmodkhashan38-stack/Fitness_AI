# Sprint 2 — Advanced Profile: design requirements

Status: **FIT-13 to FIT-16 implemented**, plus profile images and account deletion (see *Data management and profile images* below); FIT-17 not started. Sprint 2 builds on FIT-11 (authentication) and FIT-12
(mandatory fitness profile). Every ticket must keep FIT-11 and FIT-12 behaviour, data and tests intact.

| Ticket | Title | Status |
|---|---|---|
| FIT-13 | Advanced Profile page (hero, avatar, summary, statistics, section cards) | Implemented (placeholder hero until the licensed image arrives) |
| FIT-14 | Personal and Body Information Management | Implemented (birth year instead of a stored age) |
| FIT-15 | Fitness Goals and Training Preferences | Implemented (optional experience level) |
| FIT-16 | Body Weight History and Account Security | Implemented (weight history card, Security card) |
| FIT-17 | QA and Deployment | Outline, to be detailed |

Principles for the whole sprint:

- **Only real data.** Everything shown comes from the signed-in user's stored data. No fake workout statistics,
  achievements, streaks, personal records or placeholder numbers. If a value doesn't exist yet, the UI says so.
- **Existing design system.** Theme tokens, `Card`, `Button`, `Avatar`, form components, light and dark themes,
  existing breakpoints and layered architecture. No new UI or icon libraries.
- **Privacy.** Profile data is visible only to its owner (FIT-11/12 server-side ownership rules). Values are
  self-reported, not medical information.

---

## FIT-13 — Advanced Profile page

### 1. Hero banner

| Requirement | Decision |
|---|---|
| Final image | The approved dark gym-equipment image (3D-rendered gym station on a black backdrop), **full-resolution licensed file** supplied by the product owner. No generated or substitute image. |
| Until it arrives | A **temporary placeholder** built only from theme tokens (e.g. a dark gradient from `--color-surface-elevated` to `--color-background` with a faint accent glow), so the layout, sizes and overlap are final and only the image source changes later. |
| Not allowed | The 640 × 359 px Pngtree preview received earlier must **not** be committed or used in production. |
| Location (final) | `src/assets/images/profile-hero.jpg`, stored byte-for-byte as supplied, imported by the hero component. Vite emits it under `/assets/` with a content hash, so it gets the existing `Cache-Control: … immutable` rule and passes the CSP (`img-src 'self'`). Optional `srcset` variants may be generated from the original without changing its aspect ratio. |
| Display | Full width of the Profile content area; responsive height (guide: ~160 px on phones, 220–260 px on desktop); `object-fit: cover`; `object-position` on the equipment (start around 45% / 55%), tuned at 375, 390, 768 and 1440 px once the final file is available. |
| Overlay | None unless needed. If the avatar ring or nearby text lacks contrast, add a subtle bottom gradient to the page background colour, only as strong as WCAG AA requires. |
| Accessibility | Decorative: `alt=""`. |
| Offline (PWA) | Workbox precaches `html, js, css, woff2, svg, png` only. When the final file arrives, decide from its size whether to add `jpg` to the precache; otherwise the placeholder colours show offline. |
| Licence | Before release, confirm the licence terms; if attribution is required, add it (e.g. a small caption or an About/credits entry). |

### 2. Default avatar

- Circular, overlapping the bottom edge of the banner (about half its height), left-aligned with the content,
  with a ring in the page background colour. Size about 80 px on phones and 96–112 px on desktop.
- Uses the **existing `Avatar` component**, extended with a **silhouette fallback** (a user icon from
  `lucide-react`, e.g. `UserRound`, in theme colours) instead of initials. The fallback is opt-in, so other uses
  (the account menu's initials) don't change.
- No photos, stock portraits, random avatars, and no avatar derived from sex or any other profile field.
- Decorative next to the visible name (`aria-hidden`), or labelled "Profile picture of <name>" when shown alone.
- No upload, no image storage, no new database field in Sprint 2.

### 3. Identity summary

- **Name** from the authenticated user (`/api/auth/me`).
- **Fitness goal** from the fitness profile, shown with its label (e.g. "Fat Loss").
- **Experience level** (FIT-15): shown **only when the user has chosen one**; otherwise the line is omitted. No
  placeholder such as "Beginner" is invented.

### 4. Statistics (three real values)

| Statistic | Source | Format |
|---|---|---|
| Current weight | `fitnessProfile.weightKg` | `72.4 kg` |
| Height | `fitnessProfile.heightCm` | `175 cm` |
| Weekly training days | `fitnessProfile.trainingDaysPerWeek` | `4 days / week` (`1 day / week`, `0 days / week`) |

- Exactly these three. No workout counts, streaks, calories, achievements or personal records.
- Formatted with the existing `describeProfile` / `Intl.NumberFormat` helpers (one decimal at most).
- Values come from the same request as the cards (no duplicate fetch) and update immediately after an edit.

### 5. Profile section cards

Rounded cards (`Card`, `rounded-card`) in this order. Each card has a heading, a summary of its stored values and
an **Edit** action. Editing happens inside the card (expand to a form, Save / Cancel) on phones and desktop alike,
so the user never loses their place. Only one card is in edit mode at a time.

| Card | Shows (FIT-13) | Editing in FIT-13 | Extended by |
|---|---|---|---|
| Personal Information | Name, email (read-only), member since | Name, via the existing `PATCH /api/users/me` | FIT-14 |
| Body Information | Sex, birth year, age (derived), height, weight | FIT-12 fields with birth year (FIT-14) and `PATCH /api/users/me/fitness-profile`; a changed weight also records that day's history entry (FIT-16) | — |
| Weight History (FIT-16) | Summary, chart and list of the user's own entries; add, edit, delete | `/api/users/me/weight-entries` | — |
| Fitness Goals | Main goal | Existing FIT-12 field and PATCH | FIT-15 |
| Training Preferences | Training days per week, experience level | FIT-12 field and FIT-15 optional `experienceLevel`, same PATCH | Further preferences when a feature needs them |
| Account Settings | Email, theme, log out | No new account operations; links to the existing Settings page for theme | — |
| Header images | Profile photo (avatar) and cover | `/api/users/me/images/{avatar,cover}`; Cloudinary (authenticated assets) | — |
| Security (FIT-16) | Change password, active sessions, log out everywhere | `/api/auth/password`, `/api/auth/sessions`, `/api/auth/logout-all` | — |

- **FIT-12 functionality is preserved:** the same validation rules and messages, the same API calls, PATCH of
  changed fields only, the success message, focus on the first invalid field, and double-submit protection. The
  FIT-12 shared field components (`BodyMetricsFields`, `GoalFields`) are reused (split per card where needed),
  not rewritten.
- Interactive states: hover and press feedback, visible focus rings, keyboard operation, `aria-expanded` on the
  Edit toggle, focus moves into the form when editing starts and back to the Edit button on Cancel/Save.

### 6. Layout

- **Mobile first** (inspired by the product owner's UI reference): hero → overlapping avatar → name, goal (and
  experience level when available) → three statistics in one row → section cards stacked full width.
- **Desktop (≥ 1024 px):** hero across the content width; avatar and identity on the left of a row with the
  statistics; cards in a two-column grid (Personal and Body on the left, Goals, Training and Account on the right),
  with a readable maximum width.
- Works inside the existing app shell (sidebar, mobile bottom navigation, safe areas). No horizontal overflow from
  320 to 1920 px. Touch targets at least 44 px.

### 7. States

| State | Behaviour |
|---|---|
| Loading | Skeletons in the shape of the identity line, statistics and cards (existing skeleton/loading styles); hero and avatar placeholders render immediately. |
| Error | Section-level error with a Retry button (existing `ErrorFallback`); network, server and session-expiry messages from the existing error mapping; the rest of the app keeps working. |
| Empty / missing profile | Can't normally happen (the onboarding gate ensures a profile exists). If the API returns no profile, show an explanation and a link to complete it, never empty or zero statistics. |
| Saving | Card-level loading button, inputs disabled, double submits ignored. |
| Save error | Field errors next to fields, form-level message for other errors, entered values kept. |
| Saved | Card returns to view mode with the new values and a polite status message. |

### 8. Compatibility and constraints

- No new API endpoints or database fields for FIT-13; it uses `GET /api/auth/me`,
  `GET`/`PATCH /api/users/me/fitness-profile` and `PATCH /api/users/me`.
- No new dependencies. Light and dark themes. CSP unchanged.
- The low-resolution preview image is not committed anywhere.

### 9. Acceptance criteria (FIT-13)

1. The Profile page shows the hero (placeholder until the licensed image is provided), the overlapping
   silhouette avatar, the user's name and goal, and the three statistics from the user's stored profile.
2. The experience level appears only if a stored value exists (none in FIT-13).
3. The five cards show the stored values; Personal, Body, Goals and Training values can be edited with the
   FIT-12 rules, and the statistics update after saving.
4. No fake or placeholder statistics, achievements or records anywhere.
5. Loading, error, empty, saving and save-error states behave as in section 7.
6. Phone (375/390 px) and desktop (1280/1440 px) layouts match section 6; no overflow; keyboard and
   screen-reader operable; axe WCAG 2.2 AA: 0 violations; no CSP violations.
7. All FIT-11 and FIT-12 tests pass, plus new tests for the hero, avatar fallback, statistics, cards and states;
   production build and PWA verification pass.

### 10. FIT-13 implementation notes

- **Modules:** `features/account/ProfileView.tsx` (page, states, cards), `ProfileHeader.tsx` (hero, avatar,
  identity, statistics), `ProfileSectionCard.tsx` (card + disclosure), `ProfileSectionForms.tsx` (name and
  fitness card forms); `components/ui/Avatar.tsx` (`fallback="silhouette"`); `components/fitness/FitnessProfileFields.tsx`
  (`GoalField` and `TrainingDaysField` split out; `GoalFields` unchanged for registration and onboarding);
  `utils/account.ts` (name rules shared with registration); `services/api/auth.ts` `updateName` and
  `AuthProvider.updateName` (the account menu updates too). The FIT-12 `FitnessProfileSection` was replaced by the
  Body, Fitness Goals and Training Preferences cards.
- **Hero:** `ProfileHero` takes an optional `imageSrc`; it is not set yet, so the theme placeholder shows. When
  the licensed file arrives: add it as `src/assets/images/profile-hero.jpg`, import it, pass it as `imageSrc`, tune
  `object-position`, and decide the precache question (section 1).
- **Deviations from the text above:**
  - Account Settings contains the existing theme control directly, because the Settings page doesn't have one
    yet.
  - Each Edit button is labelled "Edit <section>" / "Close <section>" with `aria-expanded` and `aria-controls`.
  - Cards other than the one being edited are locked, so unsaved changes are never lost by switching cards.
- **Layout reference:** the Profile UI reference image had not been received when FIT-13 was built; the layout
  follows section 6 and should be compared with the reference when it arrives.

---

## FIT-14 — Personal and Body Information Management

Goal: complete management of the Personal Information and Body Information cards.

- Edit name (existing endpoint) and body data (sex, birth year, height, weight) with the FIT-12 rules.
- **Decision (product owner):** replace the stored **age** with a **birth year**, and **ask existing users** for
  it instead of estimating one.
- Email stays read-only unless a verified email-change flow is specified.
- Tests: validation, ownership, partial updates, UI states.

### FIT-14 implementation notes

Details, contract and test results: [fit-14-birth-year-qa-report.md](fit-14-birth-year-qa-report.md).

- **Birth year, not date of birth.** Only the year is collected (less personal data). The accepted range keeps
  the FIT-12 age rule: the user turns 16–100 during the current calendar year (UTC on both client and server).
  The age shown is the age reached this year ("29 this year"), because the birthday itself is unknown.
- **Existing profiles are not migrated by guessing.** A profile saved before FIT-14 keeps its stored `age` until
  the user adds a birth year. The Body Information card shows "Birth year: Not added", the age as entered, and an
  "Add your birth year" notice whose button opens the card's form on that field. For these users the field is
  optional, so other edits never require it. Saving a birth year removes the stored age.
- **API compatibility.** Responses always include `age` (derived, or as entered) and now `birthYear`
  (`number | null`), so an installed app that hasn't reloaded yet keeps working. Requests may still send `age`
  instead of `birthYear` (never both). It is stored as entered only while the profile has no birth year; a
  confirmed birth year is never overwritten by an old client (the request is refused on the `age` field).
- **Deployment:** two stages, backend before frontend, each from its own commit. See
  [fit-14-deployment-runbook.md](fit-14-deployment-runbook.md). No database script is needed; the change is
  additive.
- Name editing (FIT-13, `PATCH /api/users/me`) and the read-only email are unchanged.

## FIT-15 — Fitness Goals and Training Preferences

Goal: richer goal and training settings that later modules (workout planning, nutrition targets, AI coach)
can use.

- Edit the main goal and weekly training days (existing fields; delivered by FIT-13).
- **Experience level** as a new optional profile field, shown in the FIT-13 identity summary once set.
- Further training preferences to be specified before implementation; each new field needs validation, an API
  contract, and a migration plan for existing profiles (optional, or prompted).

### FIT-15 decisions (product owner)

- Levels: **Beginner** (less than 6 months of regular training), **Intermediate** (6 months to 2 years),
  **Advanced** (more than 2 years of consistent, structured training).
- **Optional everywhere:** an optional choice in registration and onboarding (Goals step), and editable in the
  Training Preferences card. "Not set" is a real choice; nothing is assumed or estimated for anyone.
- **No other preferences now** (session length, location, equipment): added when the feature that uses them is
  specified.

### FIT-15 implementation notes

Details, contract and test results: [fit-15-experience-level-qa-report.md](fit-15-experience-level-qa-report.md).

- `fitnessprofiles.experienceLevel`: optional enum, absent when not set. No migration: existing profiles simply
  have none.
- API: responses include `experienceLevel` (`"beginner" | "intermediate" | "advanced" | null`); registration and
  onboarding accept it optionally; `PATCH` sets it, or clears it with `null` (the field is removed).
- UI: the Goals step of registration and onboarding and the Training Preferences card show four choices
  (the three levels and "Not set", preselected when none is stored); the header shows a badge once set.
- **Deployment:** two stages again, backend first (the FIT-14 API rejects the new field as unknown).


## FIT-16 — Body Weight History and Account Security

Goal: track real weight changes over time and give users control over account access.

- **Weight history:** a user-owned collection of dated entries (one per user per day, unique
  `{ userId, date }` index), add, edit and delete own entries, and a simple chart or list of real entries only.
  Define how the profile's current weight relates to the latest entry.
- **Account security:** change password (current password required; Argon2id; other sessions revoked), view and
  end other active sessions, and log out everywhere. Rate limits and CSRF rules as in FIT-11.
- Tests: ownership and isolation, validation, session revocation.

### FIT-16 decisions (product owner)

- **The latest entry is the current weight.** Saving a weight in the Body Information card records that day's
  entry; adding, editing or deleting entries keeps the profile's weight equal to the latest entry (deleting the
  last remaining entry leaves the profile's weight as it is).
- **Existing users start with an empty history.** Nothing is backdated or invented from the stored weight; the
  first entry appears when they next save a weight or add one.
- **Display:** a small chart plus a list, built with SVG (no chart library).
- **Sessions** show a device label (browser and operating system parsed from the User-Agent; the raw string is
  not stored; no IP address or location) and when they were last active.
- Engineering defaults: new passwords follow the registration rules (12–128 characters); after a password change
  this device stays signed in (new token) and every other session ends; wrong current passwords are rate-limited;
  no future dates; no notes field.

### FIT-16 implementation notes

Details, contract and test results: [fit-16-weight-history-security-qa-report.md](fit-16-weight-history-security-qa-report.md).

- New collection `weightentries` (`userId`, `date` as `YYYY-MM-DD`, `weightKg`), unique `{ userId: 1, date: -1 }`.
  Every change and the profile's weight are written in one transaction.
- Registration, onboarding and a profile `PATCH` with a weight accept an optional `weighedOn` (the user's local
  day) and record that entry; without it the UTC day is used (older clients).
- `sessions` gain optional `device` and `lastActiveAt` (updated at most every 5 minutes). Sessions created
  before FIT-16 show "Unknown device" until they end.
- UI: a Weight History card after Body Information and a Security card after Account Settings on the Profile
  page.
- **Deployment:** two stages, backend first (the FIT-15 API rejects `weighedOn` as an unknown field). The change
  is additive; no migration.

## Data management and profile images (before FIT-17)

Goal: no user-entered data that can't be changed or removed, plus a profile photo and a cover.
Audit, contract and test results: [profile-data-management-qa-report.md](profile-data-management-qa-report.md).

### Decisions (product owner)

- **Storage:** Cloudinary Free (no payment method; 25 credits a month for storage, bandwidth and
  transformations). Changed from Cloudflare R2, which needs a payment method. Images are `authenticated`
  assets, fetched by the API with signed URLs and served only to their owner; the credentials stay on the API.
- **Cropping:** a built-in crop dialog (drag or arrow keys, zoom), no crop library.
- **Account gap closed:** *Delete account* (password and confirmation; deletes everything, signs out every
  device). Email change and "clear all weight history" were not chosen.
- **Release:** after FIT-16, as its own two-stage release (backend first).

### Rules

- Required account and profile fields (name, email, password, sex, birth year, height, weight, goal, training
  days) can be changed but not cleared; deleting the account is the way to remove them.
- Optional values can be cleared (experience level → "Not set"; photo and cover → default).
- Destructive actions ask first: removing an image, deleting a weight entry, logging out everywhere, deleting
  the account (password). Cancel, Escape or closing a dialog changes nothing.

## FIT-17 — QA and Deployment (outline)

- Full regression of FIT-11 to FIT-16: unit, integration (replica-set MongoDB), end-to-end through the
  Cloudflare Worker, axe accessibility, CSP, PWA update and offline behaviour.
- **Real-device testing on iPhone Safari** and an Android browser (not done in earlier tickets).
- Final hero image: licence confirmed, attribution if required, focal point and precache decision verified.
- Deployment with backward compatibility: backend first, then frontend (as in the FIT-12 readiness audit), with
  database changes additive and a written rollback order.
- Sprint 2 QA report with results and known limitations.

---

## Open items

| Item | Owner | Status |
|---|---|---|
| Profile UI design reference image | Product owner | Not received yet; FIT-13 follows section 6 and needs a visual comparison once it arrives |
| Full-resolution licensed hero image | Product owner | Pending; placeholder until then |
| Hero image licence and attribution terms | Product owner | To confirm before release |
| Detailed requirements for FIT-17 | Product owner | Outline above, to be confirmed |
| Remove the pre-FIT-14 `age` input from the API | Engineering | After installed apps have updated (e.g. with FIT-17); responses keep `age` |
