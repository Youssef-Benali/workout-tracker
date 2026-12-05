# Assumptions and decisions

The product brief is the source of truth. Where it leaves a detail open, this file records the decision used in the app.

## Repository and hosting

- Local checkout: `C:\Users\youss\Documents\Apps\training-dream`. Remote `origin`: https://github.com/Youssef-Benali/workout-tracker.git; branch `main` tracks `origin/main`. The `wt-v7` release commit is pushed, and GitHub Pages serves https://youssef-benali.github.io/workout-tracker/.
- The original brief contained the literal placeholder `<PASTE REPO URL>` and the first build was local-only. The GitHub remote was configured and pushed later; the old "no remote" note is obsolete.
- The static app was also tested mounted at a `/workout/` sub-path to match the GitHub Pages URL shape: relative assets, manifest URLs and service worker scope all resolve correctly.
- The app is completely static. It is designed to live at a GitHub Pages sub-path and every app URL is relative (`./`).
- Test tooling is not part of the deployed app and does not introduce a runtime dependency.

## Data

- The initial break is 120 seconds. It is persisted in `wt.v1.settings` only after the user changes it.
- New exercises created in the editor use 3 sets and body-weight (0 kg). The brief deliberately gives the editor no weight or set controls; the weight is editable during a workout and is written back to the program item.
- New programs start with no exercise rows. They can be saved empty; "Start workout" remains disabled until at least one row exists.
- Blank exercise names are tolerated in the editor. If a workout is started anyway, a blank name is displayed and stored as "Exercise".
- Program edits made outside a workout are explicit (Save program). Starting from the editor uses the current draft even if it has not been saved.
- Weight edits during a workout are applied to the active snapshot and, when the workout came from a saved program, written back to that program item.
- A completed session includes every exercise in the workout snapshot. Exercises without logged sets remain in the session but do not contribute to progress.
- The timer state is stored with the active workout as accumulated milliseconds plus the wall-clock time it last started. A reload therefore keeps a paused value or resumes a running count from its actual timestamp. If the break elapsed while the app was closed, the timer opens already complete without replaying the completion vibration.
- A finished session is dated on the local day it is finished. On first run, `wt.v1.programs` is seeded and the one-time history import creates `wt.v1.sessions`; `wt.v1.settings` is only created after a change.
- The historical import is defined in `app.js` because the source data lived in the phone's `localStorage`. It writes only `wt.v1.sessions` and the `importV1` flag. It merges by date: a date with any existing session is skipped, existing entries are preserved, and the merged array is sorted by date. The flag is set only after a successful write.
- Imported exercise names reuse the saved program names: Calves is stored as `Calve` and Lower back as `Elevation (lombaire)`. Romanian deadlift and Dorian biceps stay session-only extras. Unknown reps are stored as `0` and rendered without a reps line; imported sets use the schema's `t: "00:00"` placeholder because no times were supplied.
- Imported Bench and Squat weights include the 20 kg bar. A one-time `barFixV1` migration adds 20 kg to old imported Bench/Squat sets on the seven import dates, except the 7 Nov Bench (67.5 kg), 17 Nov Bench (72.5 kg) and 19 Nov Squat (75 kg), which were already totals; sets with weight 0 are skipped. Fresh installs receive the corrected values from the import and only get the marker. The migration reads and writes only `wt.v1.sessions` and `barFixV1`.

## Navigation

- All screens share the hash routes `#list`, `#program`, `#work`, `#log` and `#progress`. Program context is kept in memory; opening `#program` directly edits the first saved program.
- Internal navigation creates browser history entries. Back buttons use browser history so they return to the exact page the user came from. Direct-entry routes have a sensible fallback (`#list`).
- The active workout's calendar, progress and edit actions push a new history entry; Back returns to the active workout.

## Workout behaviour

- The rest timer counts up to the selected break. Starting, pausing, completing or changing presets is persisted with the active workout. A reload reconstructs the timer from its saved timestamps, so the count does not lose time.
- A completed timer shows the full break, turns green and vibrates `[80, 60, 80]` when vibration is available. Tapping a completed dial resets it and starts a fresh count.
- Switching exercises resets the rest timer. Set logs and reps are retained per exercise.
- The bottom Previous button is disabled on the first exercise.
- "Finish workout" saves only when at least one set is checked; it always clears the active workout and opens the calendar. Sessions can be multiple on one day.
- Swipe navigation is horizontal only (more than 50 px and clearly horizontal), so vertical scrolling still works.

## Calendar and progress

- An unfinished workout is counted on its start date as an in-progress session, and is saved on that date. It contributes a trained marker and a folded session card, but is not included in Progress until finished.
- When the calendar is opened, the latest trained day is selected, otherwise today. Navigating to a month without a visible selection chooses that month's latest trained day, otherwise the first of the month.
- The Progress metric is the best logged set weight for weighted exercises. If every logged weight for an exercise is zero, the metric is total reps for each session. An exercise is shown once it has logged sets in at least two sessions.
- "Best set" is the greatest weight in the session, not the average.
- A calendar session card shows one weight per exercise: the highest weight logged in that exercise for that session. Its reps line lists the logged reps in set order.
- Notes are stored separately in the `notes` key as `{ "YYYY-MM-DD": "text" }`, using the same local date format as sessions. Every day can have a note, including days with no session. Blank notes delete that day's entry, and the key is removed once no entries remain. The notes card renders folded after any calendar render, including after changing day or month.

## Inline exercise editing

- Every saved calendar session exercise row and Progress row opens an editor directly beneath the tapped row. In-progress workout cards stay read-only because they are not saved sessions.
- Every set in a saved session gets one weight input in kilograms and one reps input. Empty weight and empty reps are stored as 0. "Body weight" is only the row label shown for a zero/exercise weight; it never disables the weight inputs. An exercise with no sets shows one empty set row, and a set is created from it when weight or reps is entered. A new set uses the existing `{ w, r, t: "00:00" }` schema; existing timestamps and other exercises are preserved. Weight and reps edits change only that session.
- Renaming updates every past session, program item and the active workout, ignoring case and outer spaces. An empty name shows "Name required"; a rename that would put the same name twice in any session, program or the active workout shows "Name already used" and saves nothing.
- Only one editor is open at a time. Done saves, re-renders and keeps that session card open, Enter saves, Escape and Cancel close without saving, and tapping the row again closes it.

## Backup and merge

- The backup file contains only `sessions`, `programs` and `notes`, plus the `importV1`/`barFixV1` migration booleans. Active workouts, settings, flags, service-worker data and caches are never exported.
- Export uses `navigator.share({ files })` when the browser can share files, with a normal Blob download as the fallback. The filename uses the phone's local date.
- Imported files are validated for format, version, migration booleans and the exact session/program/note shapes before anything is shown. The file is capped at 5 MB and all imported strings are clamped to the app's existing limits. `importV1` or `barFixV1` being false blocks the import with "Update the app on the other phone, open it once, then export again."
- Sessions are merged by date. Identical means the same date and the same program name, exercises and sets (ids are ignored). New dates are added. A date with different content is a clash with a default "Keep this phone" choice. Because the schema allows more than one session on a date, "Keep both" keeps the local session and adds the imported one; "Keep imported" replaces the local sessions on that date. Added sessions get a new id only when theirs would collide, and the merged list is sorted by date.
- Same-date notes are combined as this phone's note, a blank line, then the imported note. If one note already contains the other as whole paragraphs, the longer one is kept, so two-way merges do not repeat text.
- Programs merge by exact program name. Existing programs keep their ids, order and items; imported exercises missing from a same-name program are appended in imported order. New programs are added.
- Exercise names that exist only in the imported file are listed with a per-name mapping selector. Mapping applies to imported sessions and programs before the merge; local data is never renamed by a mapping.
- The undo snapshot is `backupBeforeMerge = { sessions, programs, notes }`, written before the merged data and overwritten on every Apply. Undo restores those three stores, keeps sessions logged and notes changed after the merge, and then deletes the snapshot. Nothing else, including `importV1`/`barFixV1`, is changed by Apply or Undo.
- The merge preview and Apply are the only write path; choosing a file, mapping names or changing clash choices writes nothing.

## Visual and accessibility details

- All dynamic user strings are rendered with DOM text nodes and attributes. The only `innerHTML` assignments use closed, hard-coded SVG icon and illustration maps; no user text is ever interpolated into markup.
- Illustrations are a deliberately consistent family: 120×120 viewBox, 6 px accent strokes, round caps/joins, card-filled head and track-filled torso. No other fills are used.
- The app limits itself to a 420 px content column. At the narrow 360 px verification width, outer and calendar padding tighten slightly so every calendar cell still meets the 44 px touch-target requirement.
- Reduced-motion preferences disable non-essential animation, including the set pop and screen transitions.
- No modal native dialogs are used anywhere.

## wt-v8 safeguards

- Starting a workout over an active one with logged sets needs an inline confirmation.
- Import limits are 80 characters for exercise names and 100,000 for notes.
- Unparseable programs, sessions or notes are copied to `<key>.unreadable` before the app can overwrite them, and an error line is shown.
- The service worker precaches with `cache: "reload"`.
