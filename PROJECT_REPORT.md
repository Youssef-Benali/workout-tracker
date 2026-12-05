# Workout Tracker — complete project report and AI handoff

- **Last refreshed:** 2026-12-05 (Europe/Brussels)
- **Application release:** `d4785f5` — `release wt-v7: add backup and merge`
- **Cache version:** `wt-v7`
- **Verification:** `node tests/verify.cjs` → **40/40 checks passed**
- **Repository status:** branch `main` tracks `origin/main`; the v7 release is pushed and live.

This document is the primary handoff for an AI or developer continuing the project. It describes the product, architecture, every storage schema, all current behavior, test coverage, deployment, and the sharp edges that are easy to break. Read it together with [`README.md`](README.md), [`ASSUMPTIONS.md`](ASSUMPTIONS.md), and [`TODO.md`](TODO.md).

---

## wt-v8 update (2026-12-05, committed locally, not pushed)

This section overrides anything older below. Cache is `wt-v8` (next: `wt-v9`); the live app is still `wt-v7` until pushed. Tests: 44 scenarios, 44/44 passed in a cloud copy with the Google Fonts links removed and a different Chromium build.

- Replacing an active workout with logged sets asks for confirmation.
- Workouts are saved and shown on their start date.
- Renames ignore case, cover the active workout, and block duplicates in any session or program.
- Undo keeps later sessions and notes (`backupBeforeMerge.merged` records the merge result).
- Notes merge by paragraph containment; limits are now 80 (exercise name) and 100,000 (note).
- The editor remembers its program in `history.state.programId`.
- Unparseable data is copied to `<key>.unreadable`.
- The service worker precaches with `cache: "reload"`.

---

## 1. Repository and deployment

| Item | Value |
| --- | --- |
| Local repository | `C:\Users\youss\Documents\Apps\training-dream` |
| GitHub repository | https://github.com/Youssef-Benali/workout-tracker |
| Remote | `origin` → https://github.com/Youssef-Benali/workout-tracker.git |
| Branch | `main`, tracking `origin/main` |
| Latest app release commit | `d4785f5 release wt-v7: add backup and merge` |
| Live app | https://youssef-benali.github.io/workout-tracker/ |
| Live cache version | `wt-v7` (verified from the deployed `sw.js`) |
| Hosting | Static GitHub Pages, app served from a `/workout-tracker/` sub-path |
| Build step | None |
| Runtime dependencies | None (Google Fonts are an optional network enhancement) |
| Backend / accounts | None; all data stays in this browser's `localStorage` |

The app is a pure static PWA. Every app URL is relative (`./`) so the same files work at the GitHub Pages sub-path and in the local `/workout/` test mount. There is no CI workflow; verification is run locally with Playwright.

At the v7 release the local tree was clean and exactly in sync with `origin/main`. This report and small documentation corrections are committed separately after that app release.

---

## 2. Quick facts

| Item | Value |
| --- | --- |
| App name | Workout Tracker (`Workout` as the installed short name) |
| UI language | English |
| Main files | `index.html`, `styles.css`, `app.js`, `sw.js`, `manifest.webmanifest` |
| App code size | ~4,674 lines in `app.js`, ~2,286 lines in `styles.css` |
| Tracked files | 30 (including 12 screenshots) |
| Tests | 40 Playwright scenarios in `tests/verify.cjs` |
| Test last result | 40/40 passed |
| Current cache | `wt-v7`; next release must use `wt-v8` |
| Content column | max 420 px, 16 px gutters (8 px under 380 px) |
| Touch targets | 44 px minimum |
| Storage | browser `localStorage` only |
| Offline | app shell and fonts cached by the service worker |

---

## 3. What the app does

A personal, minimalist workout journal designed for one-handed phone use in the gym.

- Two seed programs, Upper and Lower.
- One-tap workout start, weight/reps logging, and an automatic rest timer.
- An active workout that survives reloads and app restarts.
- A Monday-first calendar with trained-day markers, per-day session cards, and multiple sessions allowed on one day.
- Per-day notes, autosaved as you type.
- Progress sparklines with best-set weight (or total reps for body-weight work).
- Inline editing of saved exercise rows: rename an exercise everywhere, or edit every set's weight/reps for one session.
- Backup and merge between phones: export JSON, inspect a non-destructive preview, resolve same-date clashes, map renamed exercises, apply, and undo.
- A one-time import of the user's real November 2026 history, plus a one-time barbell-weight correction.
- Automatic light/dark theme, reduced-motion support, keyboard support, PWA installability and offline use.

The app deliberately has no accounts, no backend, no sync, no sample notes, and no generated demo sessions.

---

## 4. File map

| Path | Purpose |
| --- | --- |
| `index.html` | Small shell; loads Google Fonts, manifest, `styles.css`, and deferred `app.js` |
| `styles.css` | All design tokens, light/dark themes, layout, components and responsive rules |
| `app.js` | Entire app: storage, data migrations, router, screens, workout engine, calendar, notes, progress, inline editor, backup/merge |
| `sw.js` | Versioned app-shell cache; stale-while-revalidate font cache; `skipWaiting`/`clients.claim` |
| `manifest.webmanifest` | PWA name, start URL, standalone display, orientation, theme and icons |
| `icons/` | Generated 192, 512 and maskable-512 PNGs |
| `scripts/generate_icons.py` | Reproducible icon generation with Pillow |
| `tests/server.cjs` | Local static server for tests; also serves the app at `/workout/` |
| `tests/verify.cjs` | Main Playwright verification suite (40 scenarios) |
| `tests/capture-screenshots.cjs` | Writes six screens in light and dark to `tests/screenshots/` |
| `tests/package.json` | Playwright 1.65.1 dev dependency and scripts |
| `tests/package-lock.json` | Test dependency lockfile |
| `tests/screenshots/` | 12 tracked reference screenshots |
| `README.md` | User-facing README, install/update instructions and limitations |
| `ASSUMPTIONS.md` | Product/data/behavior decisions |
| `TODO.md` | Milestone checklist and deployment status |
| `PROJECT_REPORT.md` | This handoff report |
| `.gitignore` | Excludes test output, tooling and personal/local-only files |

Generated or personal files ignored by `.gitignore`: `node_modules/`, `.tmp/`, `.test-harness/`, test reports, `brand-identity.md`, `todo-idea.txt`. Note that `ASSUMPTIONS.md` is tracked but also appears in `.gitignore`; do not delete or untrack it.

---

## 5. Architecture

### 5.1 One-file, dependency-free app

`app.js` is one strict-mode IIFE. There are no modules, imports, classes, frameworks, build tools, or runtime packages. All state and behavior live in the closure:

```js
let programs = [];          // sanitized program array
let sessions = [];          // sanitized session history
let activeWorkout = null;   // sanitized active workout
let settings = { break: 120 };
let editor = null;          // program-editor draft
let editorUi = null;
let workUi = null;
let inlineExerciseEditor = null;
let pendingExpandedSessionId = null;
let calendar = null;        // { year, month, selected }
let currentView = null;
let timerInterval = null;
let wakeLock = null;
let wakeLockRequest = null;
let dialTapTimer = null;
let routeRenderQueued = false;
let dragState = null;
let swipeState = null;
```

The app is imperative. Each screen renderer returns a DOM subtree; `renderRoute()` replaces `#app`'s children wholesale. There is no virtual DOM. `index.html` supplies the `#app` mount point and a visually hidden `#app-live` status region; it also loads Google Fonts, the manifest, `styles.css`, and deferred `app.js`.

### 5.2 Router

Routes are hash-based:

| Hash | View title | Renderer | Purpose |
| --- | --- | --- | --- |
| `#list` | Programs | `renderProgramList()` | program cards and global quick actions |
| `#program` | Edit program | `renderProgramEditor()` | edit/save/reorder/start a program |
| `#work` | Workout | `renderActiveWorkout()` or `renderIdleWorkout()` | active/idle workout |
| `#log` | Calendar | `renderCalendarScreen()` | calendar, session cards, notes, inline editor |
| `#progress` | Progress | `renderProgressScreen()` | sparklines and inline rename |
| `#backup` | Backup & merge | `renderBackupScreen()` | export/import/merge/undo |

`navigate(view)` pushes browser history; `goBack(fallback)` uses history when possible. `scheduleRouteRender()` coalesces `popstate`/`hashchange`. Direct-entry routes fall back to `#list`. The program/editor context is memory only.

### 5.3 Boot order

```js
function boot() {
  fixImportedBarWeightsV1(); // one-time correction of already imported data
  importHistoryV1();         // one-time historical session import
  loadData();                // load programs/settings/sessions/active into globals
  setInitialRoute();
  bindGlobalEvents();
  renderRoute();
  registerServiceWorker();
}
```

The order is critical:
- On a fresh install, `fixImportedBarWeightsV1()` sees no `importV1` and only writes `barFixV1`; the subsequent `importHistoryV1()` writes already-corrected weights.
- On an existing phone that already imported v1 history, `fixImportedBarWeightsV1()` sees `importV1` and applies the 20 kg bar correction once, then `importHistoryV1()` does nothing.

`loadData()`:
- If `wt.v1.programs` is absent, seeds Upper and Lower and persists them.
- Loads/sanitizes settings, sessions and active workout.
- Does not itself create `wt.v1.settings`, `notes` or `wt.v1.sessions`; the one-time import that runs immediately before it may already have created sessions.

### 5.4 DOM helpers and security

- `el(tag, attributes, ...children)` creates elements. It supports `class`, `text`, `dataset`, event handlers (`onclick` etc.) and normal attributes.
- Dynamic strings are inserted with `textContent` or DOM text nodes. `innerHTML` is used only for the hard-coded `ICON_PATHS` and `ILLUSTRATIONS` SVG maps; no user/imported text ever goes through `innerHTML`.
- `announce(message)` writes to `#app-live` (`role="status"`, `aria-live="polite"`).
- There are no native `alert`, `confirm` or `prompt` calls; static tests enforce this.
- Backup import validation reuses the app's schema/sanitizers and additionally clamps strings and caps counts.

### 5.5 CSS system

`styles.css` is a single design-token file. Key tokens:

- Colors: `--bg-a`, `--bg-b`, `--card`, `--chip`, `--ink`, `--mute`, `--track`, `--line`, `--acc`, `--on-accent`, `--ok`, `--acc-soft`, `--ok-soft`, `--hairline`.
- Fonts: `--font-ui: "Barlow", ...`; `--font-display: "Barlow Condensed", ...`.
- Geometry: `--card-radius: 24px`, `--button-radius: 20px`, `--gutter`, `--page-width: 420px`.
- Motion: `--ease`, plus reduced-motion media query.
- Dark mode is automatic via `prefers-color-scheme: dark`.
- Narrow phones (`max-width: 380px`) tighten gutters/calendar padding to keep seven 44 px cells.
- Screens: boot, shared controls, program list, editor, workout idle, active workout, calendar, progress, backup/merge, motion, responsive.

New work should reuse these tokens/components rather than invent a second visual language.

---

## 6. Screens and behavior

### 6.1 Programs (`#list`)

- Header: eyebrow, “Programs”, and four 44 px icon buttons: workout, calendar, progress, backup/merge.
- Program cards show title and exercise count; tapping opens the editor.
- “Add a new program” creates a blank draft and opens the editor.
- Deleting all programs makes the next `#list` render redirect to the editor.

### 6.2 Program editor (`#program`)

- Program title input; dirty/saved state; Save program and Start workout buttons.
- Exercise rows: name input, pointer drag handle, keyboard reordering (arrow keys), delete.
- New exercises default to 3 sets and 0 kg; the editor deliberately has no weight/set controls.
- Saving persists `wt.v1.programs`; starting uses the current draft even if unsaved.
- Starting from an active workout can open this editor and return via browser Back.

### 6.3 Workout

- `#work` shows the idle chooser (program pills) when no active workout, otherwise the active workout.
- Active workout: exercise illustration, name, weight input, set boxes, reps stepper, rest timer dial, break presets (60/120/180 s), previous/next, finish.
- Set boxes are tap-to-log with current clock time; tapping a done set clears it.
- Weight edits update the active snapshot and, for a program workout, the program item.
- Reps edits persist with the active workout.
- Swipe left/right changes exercises; horizontal-only threshold to preserve scrolling.
- Finish saves a session only if at least one set is checked; always clears `wt.v1.active`; opens the calendar.
- Screen Wake Lock is requested while active/visible and released when leaving.
- Rest timer is timestamp-based (`elapsed + startedAt`), persisted with the active workout, and reconstructed on reload. Double-tap resets; completion turns green and vibrates where supported.

### 6.4 Calendar (`#log`)

- Monday-first month grid, previous/next month, “N trained days” subtitle.
- Trained days have accent fills and a letter marker; today/selected states.
- Opening the calendar selects the latest trained day, otherwise today. Month navigation chooses that month's latest trained day or its first day.
- Selected day shows:
  - “Nothing logged on …” if no sessions; otherwise folded session cards.
  - In-progress active workout as a synthetic “Today, in progress” card.
  - Session cards show title, date/status, total sets, and unfold to exercise rows with highest weight and logged reps.
  - Notes card below the session area: folded by default, date label, accent “Written” label if a note exists, autosaving textarea, and focus on unfold.
- Multiple finished sessions can exist on one day; cards render in array order for that date.
- Saved session exercise rows are editable inline (see §6.7). In-progress workout rows are read-only.
- Notes are stored under `notes`; blank notes delete that day's entry and the whole key when empty.

### 6.5 Progress (`#progress`)

- Aggregates saved sessions only; an exercise appears after logged sets in at least two sessions.
- Weighted exercises use the best set weight per session; all-body-weight exercises use total reps.
- Shows a sparkline, latest value/unit, and delta from the first session.
- Tapping a progress row opens a name-only inline editor; renaming applies everywhere, not just that row.

### 6.6 Backup & merge (`#backup`)

See §9 for full data rules. UI:
- Export backup, Import and merge, Undo last merge (disabled without a valid `backupBeforeMerge` snapshot).
- Export uses Web Share with a file when `navigator.canShare({ files })` permits, otherwise a Blob download named `workout-backup-YYYY-MM-DD.json`.
- Import uses a hidden `.json` file picker, validation, safety migration check, a preview, clash choices, name mapping and Apply/Cancel.
- Apply writes a snapshot first, then merged data, and shows the result sentence.
- Undo shows an inline confirmation, restores, then removes the snapshot.
- Nothing is written before Apply.

### 6.7 Inline exercise editor

- Opened by tapping any saved calendar exercise row, or any Progress row.
- Inline card below the row; only one open at a time; tapping the same row again closes it; folding the session card closes it.
- Calendar editor:
  - 16 px name input.
  - One row per set with a weight input (kg, decimals, empty allowed) and a reps input (integer, empty allowed).
  - Visible “Set N”, “kg” and “reps” labels; 44 px controls.
  - Body weight is only a display label for zero/empty weight; it never hides weight inputs.
  - An exercise with no sets gets one blank set row; entering weight or reps creates a set `{ w, r, t: "00:00" }`.
  - Existing set timestamps and all other exercises are preserved. Weight/reps edits affect only this session.
- Progress editor:
  - Name-only; no weight/reps inputs because weights are session-specific.
- Rename:
  - Applied to every past session and every program item with the exact old name.
  - Empty name → inline “Name required”.
  - Name already used in the same calendar session → inline “Name already used”, no save.
  - From Progress, the duplicate check covers every session containing the old name.
- Controls: Done (primary), Cancel; Enter saves; Escape cancels; focus moves to the name input on open.
- After save, the page re-renders and the edited session card is re-expanded.

---

## 7. Storage reference

### 7.1 Keys

All access goes through guarded helpers. Most app keys use the `wt.v1.` prefix; notes, flags and the backup snapshot do not.

| Key | Type | Meaning |
| --- | --- | --- |
| `wt.v1.programs` | JSON array | Saved programs |
| `wt.v1.sessions` | JSON array | Finished session history |
| `wt.v1.active` | JSON object or absent | In-progress workout |
| `wt.v1.settings` | JSON object | Rest break preference; only written after a change |
| `notes` | JSON object | Per-day notes |
| `backupBeforeMerge` | JSON object | One-slot undo snapshot `{sessions, programs, notes}` |
| `importV1` | string `"1"` | Set after the one-time historical import succeeds |
| `barFixV1` | string `"1"` | Set after the one-time bar-weight correction/marker |

Flags use existence semantics: `readStorage(key) !== null` means set.

### 7.2 Session schema

```json
{
  "id": "import-v1-2026-11-19",
  "date": "2026-11-19",
  "title": "Lower",
  "exercises": [
    {
      "n": "Squat",
      "sets": [
        { "r": 7, "w": 75, "t": "00:00" }
      ]
    }
  ]
}
```

- `id`: non-empty string. Generated or deterministic import ids.
- `date`: local calendar date `YYYY-MM-DD`.
- `title`: program/session name.
- `exercises`: array of `{ n, sets }`.
- `sets`: array of `{ r, w, t }`.
  - `r`: integer reps; `0` is the explicit “empty/unknown” value. `sanitizeSessions` preserves `0`; active-workout `normalizeReps` otherwise clamps to ≥1.
  - `w`: kg, finite, rounded to 2 decimals; `0` means body weight/empty.
  - `t`: `"HH:MM"`; imported/manual sets use `"00:00"` unless the app logged a time.

A session may have multiple exercises and multiple sets; exercises with `sets: []` are valid and now render as editable rows in saved session cards.

### 7.3 Program schema

```json
{
  "id": "upper-...",
  "title": "Upper",
  "items": [
    { "n": "Bench", "w": 67.5, "sets": 3 }
  ]
}
```

- `id`: unique string; sanitizer regenerates duplicates/missing ids.
- `title`: non-empty string, fallback “My program”.
- `items`: `{ n, w, sets }`; `sets` clamped 1–6, `w` normalized.
- Program item names are display strings; blank names are tolerated.

### 7.4 Active workout schema

```json
{
  "id": "workout-...",
  "programId": "upper-...",
  "title": "Upper",
  "date": "2026-12-05",
  "currentIndex": 0,
  "reps": 10,
  "break": 120,
  "exercises": [
    {
      "n": "Bench",
      "w": 67.5,
      "sets": 3,
      "done": [
        { "r": 8, "w": 67.5, "t": "18:00" },
        null,
        null
      ],
      "reps": 10,
      "sourceIndex": 0
    }
  ],
  "timer": {
    "elapsed": 0,
    "running": false,
    "startedAt": null
  }
}
```

- `done` has exactly `sets` entries, each a logged set or `null`.
- `timer.startedAt` is a wall-clock epoch ms while running; elapsed is accumulated ms.
- `programId` can be `null`; `sourceIndex` can be `null`.
- `break` is one of 60/120/180.

### 7.5 Settings and notes

```json
{ "break": 120 }
```

```json
{ "2026-11-19": "How did you feel about your training today? Was it great?" }
```

- Settings key is created only after a break change.
- Note keys must be valid local dates; non-string/blank notes are dropped on read.
- The notes card autosaves on every input; blank text deletes the date entry and removes the whole `notes` key when no entries remain.

### 7.6 Seed programs

Created only when `wt.v1.programs` is absent:

| Program | Items (name, kg, sets) |
| --- | --- |
| Upper | Bench 67.5×3, Lat Pull Down 59×3, Lateral raise 10×2, Biceps curl 14×2, Triceps cable 27×2 |
| Lower | Squat 77.5×3, Leg curl 42.5×3, Calve 70×2, Abs 0×2, Elevation (lombaire) 0×2 |

### 7.7 Historical import (fresh installs)

`HISTORY_SESSIONS_V1` is hardcoded in `app.js`. It is a one-time merge guarded by `importV1`:

| Date | Program | Exercises (kg × reps; multiple sets shown in order) |
| --- | --- | --- |
| 2026-11-05 | Lower | Squat 35×2; Leg curl 39×—; Calve 0×—; Abs 0×—; Elevation (lombaire) 0×— |
| 2026-11-07 | Upper | Bench 67.5×—; Lat Pull Down 59×—; Lateral raise 10×—; Biceps curl 14×—; Triceps cable 27×— |
| 2026-11-10 | Lower | Squat 80×—; Romanian deadlift 60×—; Calve 20×—; Abs 32×—; Elevation (lombaire) 10×— |
| 2026-11-12 | Upper | Bench 90×8/8/6; Lat Pull Down 52×8, 59×8/8; Lateral raise 10×10/8; Biceps curl 12×8/5; Triceps cable 22.5×10/10; Dorian biceps 10×— |
| 2026-11-14 | Lower | Squat 85×6/6/6; Leg curl 32×6/6; Calve 20×8/8/8; Abs 36×8/8; Elevation (lombaire) 10×8/8 |
| 2026-11-17 | Upper | Bench 72.5×8/6/6; Lat Pull Down 66×8/8/6; Lateral raise 10×8/8; Biceps curl 14×6, 12×8; Triceps cable 29.3×8/4, 27×3 |
| 2026-11-19 | Lower | Squat 75×7/6/7; Leg curl 18×7/8/6, 25×1; Calve 25×8, 30×8; Abs 50×8, 54×8; Elevation (lombaire) 15×8, 20×8 |

“—” means reps 0 (unknown/empty). All sets use `t: "00:00"`. The import:
- Skips any date that already has at least one session.
- Preserves existing sessions and programs.
- Sorts the merged sessions by date.
- Sets `importV1` only after a successful write.
- Leaves the flag unset if the existing sessions payload is not an array, so it can retry.
- Uses the app's program names: “Calves” → `Calve`, “Lower back” → `Elevation (lombaire)`. Romanian deadlift and Dorian biceps are session-only extras, never added to programs.

### 7.8 Barbell-weight migration

`barFixV1` handles already-imported data from a previous release:
- If `barFixV1` exists: no-op.
- If `importV1` is absent: fresh install — write `barFixV1` only; the import already has corrected weights.
- If `importV1` exists and `barFixV1` does not: add 20 kg to Bench/Squat sets on the seven import dates, only where `w > 0`.
- Exceptions that were already totals: 7 Nov Bench (67.5), 17 Nov Bench (72.5), 19 Nov Squat (75).
- Applied changes include 5 Nov Squat 15→35, 10 Nov Squat 60→80, 12 Nov Bench 70→90, 14 Nov Squat 65→85.
- Writes only `wt.v1.sessions` and `barFixV1`; sets the flag only after a successful write.

### 7.9 Backup file format

```json
{
  "format": "workout-tracker-backup",
  "version": 1,
  "exportedAt": "2026-12-05T20:00:00.000Z",
  "data": {
    "sessions": [],
    "programs": [],
    "notes": {}
  },
  "migrations": {
    "importV1": true,
    "barFixV1": true
  }
}
```

The export deliberately excludes `wt.v1.active`, `wt.v1.settings`, `backupBeforeMerge`, service-worker caches and all other app internals.

---

## 8. Domain rules and invariants

### 8.1 Dates and time

- All user dates are local `YYYY-MM-DD`; no UTC date keys are used.
- Calendar is Monday-first; `firstWeekdayOffset` handles it.
- Rest timer uses persisted milliseconds plus wall-clock start time.
- The export timestamp is ISO (`new Date().toJSON()`); the app intentionally avoids `toISOString` because the existing static safety test forbids it.
- Tests assume `Europe/Brussels` and `en-GB`, but the app itself uses the device locale/timezone for dates and display.

### 8.2 Numbers

- `normalizeWeight`: non-finite/≤0 → 0; otherwise round to 2 decimals, cap 1000.
- `normalizeReps`: non-finite → 1; otherwise round/clamp 1–999. Used by active workouts.
- `normalizeSessionReps`: empty/non-finite/≤0 → 0; otherwise round/clamp 1–999. Used by session editing.
- Session sanitizer preserves `0` reps; this is the schema's “empty” convention.

### 8.3 Session display and progress

- Calendar exercise row shows the **highest** weight in that exercise's session sets and the list of non-zero reps.
- `0`/empty weight renders “Body weight”; empty reps render no reps line.
- Progress requires at least two sessions with sets.
- If any logged weight is >0, progress uses best weight; if every logged weight is 0, it uses total reps.
- Delta = latest − first; positive gets green styling.

### 8.4 Rename rules

- Name is trimmed before save.
- Empty → “Name required”.
- Duplicate in the same calendar session → “Name already used” and no save.
- Successful rename updates all sessions and all programs with the exact old name.
- Progress rename uses the same global rename; its duplicate check checks every session containing the old name.
- New sets use `t: "00:00"`; existing set timestamps and other fields are preserved.

### 8.5 One-time flags

- `importV1` and `barFixV1` are permanent markers. Clearing sessions does not make the historical import run again while the flags remain.
- Backup import requires both flags to be true in the incoming file; otherwise it blocks with the exact message: “Update the app on the other phone, open it once, then export again.”
- Apply/Undo never touch these flags.

### 8.6 Backup merge semantics

- **Identical session**: same date and same content signature (title, exercise order/names, set weights/reps/times). IDs are ignored. Identical imported sessions are skipped.
- **New date**: imported sessions are added.
- **Clash**: a date exists on both phones with different content. Default is **Keep this phone**.
  - Keep this phone: keep local sessions, add nothing for that date.
  - Keep imported: remove all local sessions on that date and add all imported sessions on that date.
  - Keep both: because the schema allows multiple sessions per date, keep local sessions and add the differing imported sessions. Identical imported sessions are not duplicated.
- Sessions are sorted by date after merging; local session IDs are preserved; added sessions keep their imported ID unless it collides, in which case a new ID is generated.
- Notes: new dates added; identical kept once; different notes become `local + "\n\n" + imported`. A re-import whose note is already the suffix is a no-op.
- Programs: exact-title merge; new programs added; same-title programs keep existing order/items and append imported items whose names are not already present. New IDs on collision.
- Exercise names: imported-only names are listed with per-name mapping; mapping applies to imported sessions/programs before merging. Local data is never renamed by a mapping.
- Apply writes `backupBeforeMerge = {sessions, programs, notes}` first, then writes sessions/programs/notes. Result sentence: `Added X sessions, resolved Y clashes, merged Z notes, added W programs`.
- Undo restores the snapshot, then removes it.
- Preview/mapping/clash choices write nothing until Apply.

#### Known backup-merge edge cases

- Re-importing a file whose clashes were all resolved as **Keep this phone** will show those clashes again; the app does not store a record of ignored imported session signatures. The simple “all new sessions” re-import is idempotent (tested), but strict idempotency for ignored clashes is not implemented.
- Name-mapping choices are not remembered between imports. Re-importing an unmapped file can therefore re-prompt or re-clash; reapply the mapping to reach the same result.
- The undo snapshot is built from the sanitized in-memory globals, not raw localStorage bytes. Normalized fields/unknown extra raw fields may not be byte-identical after Undo, though the app schema data is restored.
- “Keep imported” is destructive to the local sessions on that date by design; the snapshot is the safety net.
- The snapshot is one slot, overwritten on every Apply; only the last merge can be undone.

---

## 9. Backup/merge validation and limits

Constants in `app.js`:
- Maximum file size: **5 MB**.
- Maximum sessions: 5000.
- Maximum exercises per session: 200.
- Maximum sets per exercise: 100.
- Maximum programs: 200.
- Maximum items per program: 200.
- Maximum notes: 5000.
- Maximum note length: 10,000 characters.
- Maximum exercise name: 70 characters.
- Maximum title: 80 characters.
- Maximum id: 120 characters.

Validation:
1. File size and readable JSON.
2. Root object, exact format `workout-tracker-backup`, version `1`.
3. `data.sessions` and `data.programs` arrays; `data.notes` object.
4. `migrations.importV1` and `migrations.barFixV1` booleans.
5. Session/program/note entries match the app schema, with valid dates/times and finite numbers.
6. Migration flags must both be true.
7. Strings are clamped; count limits reject oversized files.

All imported content is rendered with text nodes, never HTML.

---

## 10. Service worker and PWA

- Registered only in secure contexts (`https:`, localhost, 127.0.0.1, `[::1]`).
- Shell cache: `workout-tracker-shell-${CACHE_VERSION}`; font cache: `workout-tracker-fonts-${CACHE_VERSION}`.
- `install`: `cache.addAll(SHELL_ASSETS)` then `skipWaiting()`.
- `activate`: delete old `workout-tracker-*` caches then `clients.claim()`.
- Same-origin GETs: cache-first shell, network fallback, navigation fallback to cached `index.html`, 503 if offline/uncached.
- Google Fonts requests: stale-while-revalidate; cached copy served immediately, network refresh cached; 504 fallback if unavailable.
- `SHELL_ASSETS`: `./`, `./index.html`, `./styles.css`, `./app.js`, `./manifest.webmanifest`, and the three icons.
- Current cache: `wt-v7`.
- Any new app file must be added to `SHELL_ASSETS`.
- Any change to a served app file requires a CACHE_VERSION bump. Documentation-only changes do not need one.

Manifest: standalone, portrait, start/scope `./`, relative icons, theme/background `#10131A`.

---

## 11. Tests

### 11.1 Commands

```sh
# serve locally (no build)
python -m http.server 4173 --bind 127.0.0.1
# open http://127.0.0.1:4173/

# automated verification
cd tests
npm install
npx playwright install chromium
cd ..
node tests/verify.cjs

# screenshots
node tests/capture-screenshots.cjs
```

`tests/verify.cjs` starts its own static server on a random loopback port via `tests/server.cjs`, launches headless Chromium, and runs 40 scenarios. It asserts no browser console errors or page errors per scenario.

### 11.2 Harness behavior worth knowing

- Each scenario gets a fresh browser context.
- Viewport is 390×844 by default; locale `en-GB`; timezone `Europe/Brussels`; light color scheme; service workers allowed.
- Some scenarios override viewport to 360×740 or offline mode.
- `newPage()` defaults to `importHistory = false`. It pre-sets `importV1` in an init script so unrelated tests do not receive the seven historical sessions. Scenarios that test history/import pass `{ importHistory: true }`.
- `seedBackupData()` sets both flags and clears `backupBeforeMerge`.
- The local server also maps `/workout/` to `/` to verify GitHub-Pages-style sub-path behavior.
- The suite checks static safety: no `toISOString(` in app code, no `alert|confirm|prompt`, cache version and SW behavior, manifest/icons.
- The suite checks offline reloads after the shell is cached.
- The suite checks 360 px no-horizontal-overflow for program list, editor, workout, calendar and progress.

### 11.3 Coverage map

The 40 scenarios cover:
- first run, seeded programs, exact historical import data, repeat import, skip-existing-date import, bar fix;
- program editor add/rename/delete/save/dirty and no-program redirect;
- pointer drag and keyboard exercise reordering;
- workout idle/active, set logging, weight/reps, swipe, reload persistence, timer states, break presets, finish/no-set finish, wake lock;
- calendar selection, multi-session days, in-progress card, notes fold/autosave/reload, inline weight/reps edits, body-weight and empty-set editors, rename everywhere, validation;
- progress empty state, sparklines, metrics/deltas, inline rename;
- backup export download, native share, shape, merge, clashes, notes, programs, mapping, idempotency, undo, migration safety, corrupt/oversized files, string clamps;
- offline shell/editing, 360 px layouts, sub-path hosting, manifest/icons/SW registration and static safety.

Last recorded run: **40/40 passed** on 2026-12-05.

### 11.4 Screenshots

`tests/screenshots/light/` and `dark/` contain 12 tracked PNGs: program list, editor, workout idle, workout active, calendar, progress. The backup page and the newer inline editor states are not part of that capture script, so those screenshots are older than the v6/v7 UI and should be regenerated and reviewed if visual documentation must be current.

---

## 12. Release and deployment workflow

1. Edit the static app files.
2. Run `node tests/verify.cjs` and fix failures.
3. If any served file changed (`index.html`, `styles.css`, `app.js`, `sw.js`, manifest, icons):
   - bump `CACHE_VERSION` in `sw.js` to the next `wt-vN`;
   - if a new app file was added, add it to `SHELL_ASSETS`.
4. Update docs/ASSUMPTIONS/TODO and this report when behavior changes.
5. Commit with the release pattern: `release wt-vN: <what changed>`.
6. Push to `origin main`.
7. GitHub Pages deploys the static files; the live app is https://youssef-benali.github.io/workout-tracker/.
8. On installed phones, open the app twice online: first launch installs the new worker, second serves the new shell. Chrome may need closing/reopening twice.
9. Verify the deployed `sw.js` reports the new cache version.

Current cache is `wt-v7`; the next app release should be `wt-v8`.

Documentation-only changes do not require a cache bump. The report file is not part of `SHELL_ASSETS`.

---

## 13. Commit and release history

| Commit | Meaning |
| --- | --- |
| `375bd6e`, `9cba5c8` | Initial app, verification and visual polish |
| `c75829c` | Sub-path/PWA verification and release status |
| `5f812c7` | `wt-v2` — per-day Notes |
| `ba92624` | `wt-v3` — one-time November 2026 history import |
| `4393009` | `wt-v4` — barbell weight correction and migration |
| `90a7b89` | `wt-v5` — inline exercise editing |
| `c9b8ddd` | `wt-v6` — complete per-set weight/reps editor |
| `d4785f5` | `wt-v7` — Backup & merge |

All v2–v7 release commits are pushed; v7 is live.

---

## 14. Known limitations and sharp edges

- **Local-only data.** No backend, accounts or automatic sync. Clearing site data loses everything; Backup & merge is the manual transport.
- **Backup import is not literally idempotent for ignored clashes.** Keep-this-phone resolutions and name mappings are not remembered, as described in §8.6. New-session merges are idempotent and tested.
- **In-progress calendar cards are read-only.** Only saved sessions can be inline-edited; the active workout is edited on the Workout screen.
- **Keep imported deletes local sessions on that date.** It is undoable via `backupBeforeMerge`.
- **Keep both adds a separate session** because the schema allows multiple sessions per date; it does not merge exercises into one card.
- **Undo snapshot is sanitized.** It restores the app schema data, not byte-for-byte raw storage.
- **Outside the backup page, write failures are silent.** Shared storage helpers catch quota/private-mode errors and return false; existing workout/notes saves do not surface a toast. Backup apply/undo explicitly show storage errors.
- **Flags are permanent.** Once `importV1`/`barFixV1` are set, deleting sessions does not rerun those imports.
- **Screenshots are stale.** The tracked 12 screenshots predate the v6/v7 UI and do not include the backup page.
- **No CI.** Tests are manual Playwright runs; there is no `.github/workflows`.
- **PWA update needs two opens.** The SW uses `skipWaiting`/`claim`, but Chrome may still require closing/reopening twice.
- **First load needs network for fonts.** Barlow/Barlow Condensed come from Google Fonts; system fallbacks keep the app usable offline afterward.
- **Vibration is Android Chrome only**; it cannot fire while the app is backgrounded/screen off.
- **No schema migration framework.** Future schema changes must add a new one-time flag/migration analogous to `importV1`/`barFixV1`, or sanitize without losing data.
- **Do not change `toISOString` behavior blindly.** The static safety test currently requires no `toISOString(` in `app.js`; export uses `toJSON()`. Update the test deliberately if this convention changes.
- **`.gitignore` includes `ASSUMPTIONS.md` even though it is tracked.** Do not delete/untrack it; tracked files are still versioned.
- **Personal/local-only files:** `brand-identity.md` and `todo-idea.txt` are ignored; do not assume they are part of the app.

---

## 15. Safe extension checklist for the next AI

1. Read this report, `README.md`, `ASSUMPTIONS.md`, the current tests and the relevant app section before editing.
2. Preserve all existing localStorage keys and schemas. Never delete/migrate a key casually. Never clear real workout data.
3. Keep the app dependency-free and build-free unless the user explicitly asks otherwise.
4. Reuse `el()`, `textContent`, existing CSS tokens/components and the current visual language. Do not restyle unrelated screens.
5. Never interpolate user/imported text into `innerHTML`; only the fixed SVG maps may use it.
6. Keep 44 px touch targets, focus-visible outlines, keyboard paths and dark/light behavior.
7. Avoid native dialogs; use inline cards/confirmations.
8. For any served-file change, bump `CACHE_VERSION` and update the cache test/docs.
9. For new app files, add them to `SHELL_ASSETS`.
10. Run `node tests/verify.cjs`; add scenarios for new behavior. The suite asserts console/page errors, so keep the browser clean.
11. If changing the backup merge, test all clash choices, notes, programs, mapping, repeat import, undo, flags, corrupted files and limits.
12. If changing historical import/bar-fix logic, remember the boot order and the permanent flags.
13. Update `README.md`, `ASSUMPTIONS.md`, `TODO.md` and this report when behavior or deployment changes.
14. Commit as `release wt-vN: ...`, push `main`, verify the live `sw.js` version, and remember installed phones may need two launches.

---

## 16. Quick reference

**Repository:** `C:\Users\youss\Documents\Apps\training-dream`  
**GitHub:** https://github.com/Youssef-Benali/workout-tracker  
**Live app:** https://youssef-benali.github.io/workout-tracker/  
**Current app release:** `d4785f5` (`wt-v7`)  
**Next cache:** `wt-v8`  
**Tests:** `node tests/verify.cjs` (last: 40/40)  
**Serve:** `python -m http.server 4173 --bind 127.0.0.1`

If there is a conflict between this report and older notes in `ASSUMPTIONS.md`/`TODO.md`, this report reflects the v7 state and the current remote/deployment facts.
