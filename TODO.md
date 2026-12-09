# Build checklist

## M1 — Foundation
- [x] Initialize repository and project docs
- [x] Generate and verify PWA icons (192, 512, maskable 512)
- [x] Add shared visual foundation (tokens, typography, layout)

## M2 — App core
- [x] Storage layer with `wt.v1.` keys and guarded access
- [x] Seeded Upper and Lower programs
- [x] Hash router with browser Back support
- [x] Shared header, icon buttons, illustrations

## M3 — Programs
- [x] Program list cards, add program and header actions
- [x] Program editor title editing and save states
- [x] Exercise add, rename, remove
- [x] Pointer drag reorder and keyboard reorder
- [x] Start workout from the editor

## M4 — Workout
- [x] Idle workout chooser
- [x] Active workout layout and break selector
- [x] Timestamp rest timer, double tap reset, completion state
- [x] Weight, set boxes, reps stepper, autosave
- [x] Exercise navigation, swipe, finish and session history
- [x] Screen Wake Lock handling

## M5 — History and progress
- [x] Calendar month grid, trained/today/selected states
- [x] Day selection, folded session cards and in-progress session
- [x] Progress sparklines, deltas and empty state

## M6 — PWA and docs
- [x] Manifest, icons and metadata
- [x] Service worker caching and registration
- [x] README install/update/limitations
- [x] ASSUMPTIONS review

## M7 — Verification
- [x] Playwright automated behaviour suite
- [x] Manifest, icon, service worker, console checks
- [x] 360x740 overflow and top-bar layout checks

## M8 — Visual QA
- [x] Light screenshots of all six screens
- [x] Dark screenshots of all six screens
- [x] Review and fix visual defects

## M9 — Release
- [x] Final regression run
- [x] All work committed to `main`
- [x] Push attempted and result recorded

## M10 — Historical import
- [x] One-time `importV1` merge of the seven November 2026 sessions
- [x] Skip dates that already have a session; preserve all existing data
- [x] Cache bumped to `wt-v3`

## M11 — Barbell weight fix
- [x] Correct Bench and Squat weights in the fresh-import data
- [x] One-time `barFixV1` migration for already imported sessions
- [x] Cache bumped to `wt-v4`

## M12 — Inline exercise editing
- [x] Tappable exercise rows in session cards and on Progress
- [x] Inline name and per-set weight editor with validation
- [x] Global renames across sessions and programs
- [x] Cache bumped to `wt-v5`

## M13 — Complete per-set editor
- [x] Remove the body-weight editing lock and add per-set weight + reps inputs
- [x] Empty exercises show one editable set row
- [x] Cache bumped to `wt-v6`

## M14 — Backup and merge
- [x] JSON export with share/download fallback
- [x] Validated import with clash, notes, program and name-mapping preview
- [x] Snapshot, merged apply, idempotency and undo
- [x] Cache bumped to `wt-v7`

## M15 — Bug fixes
- [x] Fix the 12 review findings, with tests (44/44)
- [x] Cache bumped to `wt-v8`
- [ ] Push and verify the live `sw.js`

## M16 — Version and changelog
- [x] Version label with foldable changelog on Programs
- [x] Cache bumped to `wt-v9`

## M17 — Version always visible
- [x] Programs screen fits the viewport; only the program list scrolls
- [x] Cache bumped to `wt-v10`

## M18 — Plan days
- [x] Add a saved program, with editable weights, to any calendar day
- [x] One-time import of the missing 24 Nov lower day (`importV2`)
- [x] Cache bumped to `wt-v11`

## M19 — Safe workouts
- [x] Floating resume button with live rest timer
- [x] Confirmation before quitting or finishing a workout
- [x] Add or remove sets during a workout (up to 30)
- [x] Cache bumped to `wt-v12`

## M20 — Calendar actions
- [x] Draggable resume button with entrance effect
- [x] Add sets to a saved exercise in the calendar
- [x] Swipe a workout: left deletes, right edits (long swipe runs the action)
- [x] Cache bumped to `wt-v13`

## M21 — Workout top bar
- [x] Edit, calendar and progress icons folded into one dropdown menu
- [x] Quit button beside the menu: Save and quit, Quit without saving, Cancel
- [x] Cache bumped to `wt-v14`

Push and deployment status: `origin` is https://github.com/Youssef-Benali/workout-tracker.git, `main` tracks `origin/main`, and the `wt-v7` release commit is pushed. GitHub Pages serves the app at https://youssef-benali.github.io/workout-tracker/; the deployed `sw.js` reports `wt-v7`.
