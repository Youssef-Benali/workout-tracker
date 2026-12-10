/* ==========================================================================
   Workout Tracker
   A dependency-free offline workout journal.
   ========================================================================== */

(() => {
  "use strict";

  const APP_NAME = "Workout Tracker";
  const BREAKS = [60, 120, 180];
  const DEFAULT_BREAK = 120;
  const VALID_VIEWS = new Set([
    "list",
    "program",
    "work",
    "log",
    "progress",
    "backup"
  ]);
  const STORAGE_KEYS = Object.freeze({
    programs: "wt.v1.programs",
    sessions: "wt.v1.sessions",
    active: "wt.v1.active",
    settings: "wt.v1.settings",
    notes: "notes",
    backupBeforeMerge: "backupBeforeMerge",
    bubble: "wt.v1.bubble"
  });
  // Newest first. The first entry is the version shown on the Programs screen;
  // keep it in step with CACHE_VERSION in sw.js.
  const CHANGELOG = Object.freeze([
    { version: "v15", date: "10 Dec 2026", text: "Swipe left to delete a workout in progress, menu and quit icons swapped." },
    { version: "v14", date: "9 Dec 2026", text: "Workout top bar: icons folded into one menu, quit button with save or discard choice." },
    { version: "v13", date: "9 Dec 2026", text: "Draggable resume button with an entrance effect, add sets in the calendar, swipe a workout to edit or delete it." },
    { version: "v12", date: "8 Dec 2026", text: "Floating resume button with the rest timer, confirmation before quitting a workout, add or remove sets." },
    { version: "v11", date: "8 Dec 2026", text: "Add a saved program to any day of the calendar, with editable weights. Missing 24 Nov lower day filled in." },
    { version: "v10", date: "5 Dec 2026", text: "The version stays visible at the bottom of any screen size." },
    { version: "v9", date: "5 Dec 2026", text: "Version number and changelog on the Programs screen." },
    { version: "v8", date: "5 Dec 2026", text: "Safer workout replacement and merge undo, plus fixes for dates, renames, notes, Back and updates." },
    { version: "v7", date: "5 Dec 2026", text: "Backup and merge between phones." },
    { version: "v6", date: "24 Nov 2026", text: "Edit the weight and reps of every set." },
    { version: "v5", date: "19 Nov 2026", text: "Edit exercises directly in the calendar and Progress." },
    { version: "v4", date: "19 Nov 2026", text: "Bar weight added to imported Bench and Squat sets." },
    { version: "v3", date: "19 Nov 2026", text: "November 2026 workout history imported." },
    { version: "v2", date: "19 Nov 2026", text: "Daily notes in the calendar." },
    { version: "v1", date: "19 Nov 2026", text: "Programs, workouts, rest timer, calendar and progress." }
  ]);
  const BACKUP_FORMAT = "workout-tracker-backup";
  const BACKUP_VERSION = 1;
  const BACKUP_MAX_BYTES = 5 * 1024 * 1024;
  const MONTHS = [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December"
  ];
  const MONTHS_SHORT = [
    "Jan",
    "Feb",
    "Mar",
    "Apr",
    "May",
    "Jun",
    "Jul",
    "Aug",
    "Sep",
    "Oct",
    "Nov",
    "Dec"
  ];
  const WEEKDAYS_LONG = [
    "Sunday",
    "Monday",
    "Tuesday",
    "Wednesday",
    "Thursday",
    "Friday",
    "Saturday"
  ];
  const WEEKDAYS_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const WEEKDAYS_MONDAY_FIRST = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"];
  const VIEW_TITLES = Object.freeze({
    list: "Programs",
    program: "Edit program",
    work: "Workout",
    log: "Calendar",
    progress: "Progress",
    backup: "Backup & merge"
  });
  const SVG_NS = "http://www.w3.org/2000/svg";

  const appEl = document.getElementById("app");
  const liveEl = document.getElementById("app-live");

  let programs = [];
  let sessions = [];
  let activeWorkout = null;
  let settings = { break: DEFAULT_BREAK };
  let editor = null;
  let editorUi = null;
  let workUi = null;
  let inlineExerciseEditor = null;
  let pendingExpandedSessionId = null;
  let calendar = null;
  let currentView = null;
  let timerInterval = null;
  let wakeLock = null;
  let wakeLockRequest = null;
  let dialTapTimer = null;
  let routeRenderQueued = false;
  let dragState = null;
  let swipeState = null;

  /* -----------------------------------------------------------------------
     Small utilities
     ----------------------------------------------------------------------- */

  const NOTE_MAX_LENGTH = 100000;
  const MAX_ACTIVE_SETS = 30;

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function clampInt(value, min, max) {
    const number = Number(value);
    if (!Number.isFinite(number)) return min;
    return clamp(Math.round(number), min, max);
  }

  function normalizeWeight(value) {
    const number = Number(value);
    if (!Number.isFinite(number) || number <= 0) return 0;
    return Math.min(1000, Math.round(number * 100) / 100);
  }

  function normalizeReps(value) {
    const number = Number(value);
    if (!Number.isFinite(number)) return 1;
    return clampInt(number, 1, 999);
  }

  function normalizeSessionReps(value) {
    if (value === "" || value === null || value === undefined) return 0;
    const number = Number(value);
    if (!Number.isFinite(number) || number <= 0) return 0;
    return clamp(Math.round(number), 1, 999);
  }

  function formatNumber(value) {
    const number = Number(value);
    if (!Number.isFinite(number)) return "0";
    const rounded = Math.round(number * 100) / 100;
    return Number.isInteger(rounded) ? String(rounded) : String(rounded).replace(/0+$/, "");
  }

  function pad2(value) {
    return String(value).padStart(2, "0");
  }

  function uid(prefix) {
    try {
      if (globalThis.crypto && typeof globalThis.crypto.randomUUID === "function") {
        return `${prefix}-${globalThis.crypto.randomUUID()}`;
      }
    } catch (error) {
      // A timestamp fallback is enough for a single-device, single-user app.
    }
    return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`;
  }

  function localDateString(date = new Date()) {
    return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
  }

  function todayLocalDate() {
    return localDateString(new Date());
  }

  function isValidDateString(value) {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
      return false;
    }
    const parts = value.split("-").map(Number);
    const date = new Date(parts[0], parts[1] - 1, parts[2], 12, 0, 0, 0);
    return (
      date.getFullYear() === parts[0] &&
      date.getMonth() === parts[1] - 1 &&
      date.getDate() === parts[2]
    );
  }

  function dateFromString(value) {
    if (!isValidDateString(value)) return null;
    const parts = value.split("-").map(Number);
    return new Date(parts[0], parts[1] - 1, parts[2], 12, 0, 0, 0);
  }

  function formatClock(date = new Date()) {
    return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
  }

  function formatSessionDate(value) {
    const date = dateFromString(value);
    if (!date) return "";
    return `${WEEKDAYS_SHORT[date.getDay()]} ${date.getDate()} ${MONTHS_SHORT[date.getMonth()]}`;
  }

  function formatLongDay(value) {
    const date = dateFromString(value);
    if (!date) return "";
    return `${date.getDate()} ${MONTHS[date.getMonth()]}`;
  }

  function formatFullDateForLabel(value) {
    const date = dateFromString(value);
    if (!date) return "";
    return `${WEEKDAYS_LONG[date.getDay()]} ${date.getDate()} ${MONTHS[date.getMonth()]} ${date.getFullYear()}`;
  }

  function formatMonthYear(year, month) {
    return `${MONTHS[month]} ${year}`;
  }

  function firstWeekdayOffset(year, month) {
    const day = new Date(year, month, 1, 12, 0, 0, 0).getDay();
    return (day + 6) % 7;
  }

  function daysInMonth(year, month) {
    return new Date(year, month + 1, 0, 12, 0, 0, 0).getDate();
  }

  function formatDurationMs(milliseconds) {
    const totalSeconds = Math.max(0, Math.floor(milliseconds / 1000));
    const minutes = Math.floor(totalSeconds / 60);
    return `${minutes}:${pad2(totalSeconds % 60)}`;
  }

  function formatRepsList(reps) {
    if (!Array.isArray(reps) || reps.length === 0) return "";
    const loggedReps = reps.map(Number).filter((value) => value > 0);
    if (loggedReps.length === 0) return "";
    return `${loggedReps.join(", ")} reps`;
  }

  function pluralize(value, singular, plural = `${singular}s`) {
    return Number(value) === 1 ? singular : plural;
  }

  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, (character) => {
      const entities = {
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;"
      };
      return entities[character];
    });
  }

  function announce(message) {
    if (!liveEl) return;
    liveEl.textContent = "";
    window.requestAnimationFrame(() => {
      liveEl.textContent = message;
    });
  }

  function vibrate(pattern) {
    try {
      if (navigator && typeof navigator.vibrate === "function") {
        navigator.vibrate(pattern);
      }
    } catch (error) {
      // Vibration is an enhancement and is unavailable on many browsers.
    }
  }

  function makeId(prefix) {
    return uid(prefix);
  }

  /* -----------------------------------------------------------------------
     DOM helpers
     ----------------------------------------------------------------------- */

  function el(tag, attributes = {}, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(attributes || {})) {
      if (value === undefined || value === null || value === false) continue;
      if (key === "class") {
        node.className = value;
      } else if (key === "text") {
        node.textContent = String(value);
      } else if (key === "dataset") {
        for (const [dataKey, dataValue] of Object.entries(value)) {
          node.dataset[dataKey] = String(dataValue);
        }
      } else if (key.startsWith("on") && typeof value === "function") {
        node.addEventListener(key.slice(2).toLowerCase(), value);
      } else if (value === true) {
        node.setAttribute(key, "");
      } else {
        node.setAttribute(key, String(value));
      }
    }
    const appendChild = (child) => {
      if (child === undefined || child === null || child === false) return;
      node.append(child instanceof Node ? child : document.createTextNode(String(child)));
    };
    children.flat(Infinity).forEach(appendChild);
    return node;
  }

  function clearNode(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  const ICON_PATHS = Object.freeze({
    trash:
      '<path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M19 6l-1 14H6L5 6"/><path d="M10 11v6M14 11v6"/>',
    dumbbell:
      '<path d="M4 9v6M7 7v10M17 7v10M20 9v6M7 12h10"/>',
    calendar:
      '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M16 3v4M8 3v4M3 10h18"/>',
    trendingUp:
      '<path d="M3 17l6-6 4 4 8-8"/><path d="M15 7h6v6"/>',
    arrowLeft:
      '<path d="M19 12H5"/><path d="M11 18l-6-6 6-6"/>',
    chevronRight:
      '<path d="M9 18l6-6-6-6"/>',
    chevronLeft:
      '<path d="M15 18l-6-6 6-6"/>',
    chevronDown:
      '<path d="M6 9l6 6 6-6"/>',
    menu:
      '<path d="M4 7h16M4 12h16M4 17h16"/>',
    plus:
      '<path d="M12 5v14M5 12h14"/>',
    x:
      '<path d="M18 6L6 18M6 6l12 12"/>',
    check:
      '<path d="M20 6L9 17l-5-5"/>',
    pencil:
      '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 013 3L7 19l-4 1 1-4L16.5 3.5z"/>',
    minus:
      '<path d="M5 12h14"/>',
    download:
      '<path d="M12 3v12"/><path d="M7 10l5 5 5-5"/><path d="M5 21h14"/>',
    grip:
      '<circle cx="9" cy="6" r="1.4" fill="currentColor" stroke="none"/><circle cx="15" cy="6" r="1.4" fill="currentColor" stroke="none"/><circle cx="9" cy="12" r="1.4" fill="currentColor" stroke="none"/><circle cx="15" cy="12" r="1.4" fill="currentColor" stroke="none"/><circle cx="9" cy="18" r="1.4" fill="currentColor" stroke="none"/><circle cx="15" cy="18" r="1.4" fill="currentColor" stroke="none"/>'
  });

  function makeIcon(name, className = "") {
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "2");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("focusable", "false");
    if (className) svg.setAttribute("class", className);
    // Only trusted, hard-coded icon path data is ever sent through innerHTML.
    svg.innerHTML = ICON_PATHS[name] || "";
    return svg;
  }

  function iconButton(name, label, onClick, extraClass = "") {
    const button = el(
      "button",
      {
        class: `icon-btn${extraClass ? ` ${extraClass}` : ""}`,
        type: "button",
        "aria-label": label
      },
      makeIcon(name)
    );
    if (typeof onClick === "function") {
      button.addEventListener("click", onClick);
    }
    return button;
  }

  function makeBackButton(fallback) {
    const button = el(
      "button",
      { class: "back-button", type: "button", "aria-label": "Back" },
      makeIcon("arrowLeft")
    );
    button.addEventListener("click", () => goBack(fallback));
    return button;
  }

  function makeExerciseArt(name) {
    const key = getIllustrationKey(name);
    const wrapper = el("span", {
      class: "exercise-art",
      "aria-hidden": "true",
      dataset: { illustration: key }
    });
    // The SVG family is a closed, hard-coded map and never contains user text.
    wrapper.innerHTML = ILLUSTRATIONS[key] || ILLUSTRATIONS.generic;
    return wrapper;
  }

  /* -----------------------------------------------------------------------
     Exercise illustrations
     A single visual family: 120x120, accent stroke 6, round joins, card head,
     track torso. The rest of every drawing is stroke-only.
     ----------------------------------------------------------------------- */

  const ILLUSTRATIONS = Object.freeze({
    bench: `<svg viewBox="0 0 120 120" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false"><g stroke="var(--acc)" stroke-width="6" stroke-linecap="round" stroke-linejoin="round">
      <path d="M34 24h52"/>
      <path d="M34 17v14M86 17v14"/>
      <circle cx="34" cy="65" r="10" fill="var(--card)"/>
      <path d="M43 67c12-8 27-7 36 2l-4 10c-12-2-24-2-34 1z" fill="var(--track)"/>
      <path d="M52 64l-7 10"/>
      <path d="M48 51l-6-13 5-14M70 52l8-14-5-14"/>
      <path d="M21 84h76M31 84v20M87 84v20"/>
      <path d="M76 75l11 10 11 1"/>
    </g></svg>`,
    pullup: `<svg viewBox="0 0 120 120" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false"><g stroke="var(--acc)" stroke-width="6" stroke-linecap="round" stroke-linejoin="round">
      <path d="M18 20h84"/>
      <circle cx="60" cy="37" r="10" fill="var(--card)"/>
      <path d="M49 56c5-7 17-7 22 0l-2 26c-5 5-13 5-18 0z" fill="var(--track)"/>
      <path d="M50 55l-10-12-2-23M70 55l10-12 2-23"/>
      <path d="M54 81l-5 23h-8M66 81l6 21h10"/>
    </g></svg>`,
    pushup: `<svg viewBox="0 0 120 120" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false"><g stroke="var(--acc)" stroke-width="6" stroke-linecap="round" stroke-linejoin="round">
      <path d="M10 105h100"/>
      <circle cx="31" cy="55" r="10" fill="var(--card)"/>
      <path d="M39 59c12-6 29-2 43 10l-3 11c-14-8-27-11-39-9z" fill="var(--track)"/>
      <path d="M47 69l-7 21-2 15M59 74l-6 21-2 10"/>
      <path d="M80 79l19 12 9 14"/>
      <path d="M103 98l7 7"/>
    </g></svg>`,
    latpull: `<svg viewBox="0 0 120 120" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false"><g stroke="var(--acc)" stroke-width="6" stroke-linecap="round" stroke-linejoin="round">
      <path d="M22 24h76M22 17v14M98 17v14"/>
      <path d="M60 4v16"/>
      <circle cx="60" cy="52" r="10" fill="var(--card)"/>
      <path d="M51 63c6-6 12-6 18 0l3 24c-8 6-16 6-24 0z" fill="var(--track)"/>
      <path d="M53 64L37 45 27 27M67 64l16-19 10-18"/>
      <path d="M48 86h24M60 88v11M51 109h18M42 91h36"/>
    </g></svg>`,
    lateralraise: `<svg viewBox="0 0 120 120" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false"><g stroke="var(--acc)" stroke-width="6" stroke-linecap="round" stroke-linejoin="round">
      <circle cx="60" cy="24" r="10" fill="var(--card)"/>
      <path d="M51 40c6-5 12-5 18 0l-2 36c-5 4-9 4-14 0z" fill="var(--track)"/>
      <path d="M52 48L23 48M68 48l29 0"/>
      <path d="M19 40v16M12 44v8M101 40v16M108 44v8"/>
      <path d="M54 75l-9 17-7 16M66 75l9 17 7 16"/>
    </g></svg>`,
    bicepscur: `<svg viewBox="0 0 120 120" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false"><g stroke="var(--acc)" stroke-width="6" stroke-linecap="round" stroke-linejoin="round">
      <circle cx="51" cy="25" r="10" fill="var(--card)"/>
      <path d="M43 40c6-5 13-5 18 0l-1 39c-5 4-10 4-15 0z" fill="var(--track)"/>
      <path d="M60 50l21 18-4-32"/>
      <path d="M43 78L36 98l-7 12M57 79l7 18 8 13"/>
      <path d="M68 34h22M68 27v14M90 27v14"/>
      <path d="M43 48L31 70l7 12"/>
    </g></svg>`,
    triceps: `<svg viewBox="0 0 120 120" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false"><g stroke="var(--acc)" stroke-width="6" stroke-linecap="round" stroke-linejoin="round">
      <path d="M106 12v94M98 108h16M106 34h-7"/>
      <circle cx="96" cy="24" r="8"/>
      <path d="M94 32l-12 26"/>
      <circle cx="43" cy="27" r="10" fill="var(--card)"/>
      <path d="M35 42c7-6 14-6 20 0l-2 37c-6 5-11 5-16 0z" fill="var(--track)"/>
      <path d="M55 51l20-13 7 20"/>
      <path d="M82 58l-6 7M84 61l2 9"/>
      <path d="M38 78l-6 19-7 12M53 79l6 18 8 13"/>
      <path d="M37 47L25 68l8 10"/>
    </g></svg>`,
    squat: `<svg viewBox="0 0 120 120" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false"><g stroke="var(--acc)" stroke-width="6" stroke-linecap="round" stroke-linejoin="round">
      <path d="M18 46h84M24 38v16M96 38v16"/>
      <circle cx="60" cy="24" r="10" fill="var(--card)"/>
      <path d="M51 50c6-5 12-5 18 0l-2 26c-5 4-9 4-14 0z" fill="var(--track)"/>
      <path d="M52 48l-9-4M68 48l9-4"/>
      <path d="M54 74l-20 9-6 22M66 74l20 9 6 22"/>
      <path d="M25 103h12M83 103h12"/>
    </g></svg>`,
    legcurl: `<svg viewBox="0 0 120 120" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false"><g stroke="var(--acc)" stroke-width="6" stroke-linecap="round" stroke-linejoin="round">
      <path d="M18 84h84M30 84v18M90 84v18"/>
      <circle cx="28" cy="58" r="10" fill="var(--card)"/>
      <path d="M36 66c12-6 28-5 42 2l-2 12c-13-4-27-4-40 0z" fill="var(--track)"/>
      <path d="M44 78l-5 14"/>
      <path d="M77 73l18 4-7 22"/>
      <path d="M88 99l-5 8M95 99l-3 8"/>
      <circle cx="86" cy="55" r="5"/>
    </g></svg>`,
    calfraise: `<svg viewBox="0 0 120 120" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false"><g stroke="var(--acc)" stroke-width="6" stroke-linecap="round" stroke-linejoin="round">
      <path d="M20 110h80"/>
      <path d="M30 102h60M34 102v8M86 102v8"/>
      <circle cx="60" cy="18" r="10" fill="var(--card)"/>
      <path d="M51 33c6-5 12-5 18 0l-2 34c-5 4-9 4-14 0z" fill="var(--track)"/>
      <path d="M52 41L36 54l-3 13M68 41l16 13 3 13"/>
      <path d="M55 71l-2 10M65 71l2 10"/>
      <path d="M53 81L39 98l-4 4M67 81l14 17 4 4"/>
    </g></svg>`,
    abs: `<svg viewBox="0 0 120 120" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false"><g stroke="var(--acc)" stroke-width="6" stroke-linecap="round" stroke-linejoin="round">
      <path d="M12 103h96"/>
      <circle cx="31" cy="56" r="10" fill="var(--card)"/>
      <path d="M39 63c5-7 12-8 18-3l19 19c5 5 3 13-4 15l-9 1-16-11-11-12z" fill="var(--track)"/>
      <path d="M45 67l16 8 15 8"/>
      <path d="M72 91l18-27 14 22"/>
      <path d="M93 96l8 5"/>
    </g></svg>`,
    backextension: `<svg viewBox="0 0 120 120" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false"><g stroke="var(--acc)" stroke-width="6" stroke-linecap="round" stroke-linejoin="round">
      <path d="M12 106h96"/>
      <path d="M34 82l50-18M42 82v20M80 68v34"/>
      <circle cx="26" cy="47" r="10" fill="var(--card)"/>
      <path d="M34 56c10 4 22 8 38 14l-4 12c-16-5-28-7-40-7z" fill="var(--track)"/>
      <path d="M40 62l11 10M50 58l8 8"/>
      <path d="M70 80l20 8 13 12"/>
      <path d="M101 97l7 8"/>
    </g></svg>`,
    generic: `<svg viewBox="0 0 120 120" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false"><g stroke="var(--acc)" stroke-width="6" stroke-linecap="round" stroke-linejoin="round">
      <circle cx="58" cy="23" r="10" fill="var(--card)"/>
      <path d="M49 38c6-5 13-5 18 0l-1 36c-5 4-10 4-15 0z" fill="var(--track)"/>
      <path d="M50 45L34 66M66 45l13 18"/>
      <path d="M52 74l-8 17-5 11M64 74l8 17 5 11"/>
      <path d="M31 68h14M31 62v12M25 65v6M45 65v6"/>
    </g></svg>`
  });

  function getIllustrationKey(name) {
    const normalized = String(name || "").trim().toLowerCase();

    // Precise compound movements intentionally come first.
    if (/(lat\s*pull|lat\s*pulldown|pulldown|pull\s*down)/.test(normalized)) {
      return "latpull";
    }
    if (/(leg\s*curl)/.test(normalized)) {
      return "legcurl";
    }
    if (/(pull[\s-]*up|chin[\s-]*up|pullup|chinup)/.test(normalized)) {
      return "pullup";
    }
    if (/(push[\s-]*up|pushup)/.test(normalized)) {
      return "pushup";
    }
    if (/bench/.test(normalized)) {
      return "bench";
    }
    if (/(lateral\s*raise|lateral|side\s*raise|abduction)/.test(normalized)) {
      return "lateralraise";
    }
    if (/(biceps?|bicep|arm\s*curl|\bcurl\b)/.test(normalized)) {
      return "bicepscur";
    }
    if (/(triceps?|tricep|cable\s*push\s*down|rope\s*push\s*down)/.test(normalized)) {
      return "triceps";
    }
    if (/squat/.test(normalized)) {
      return "squat";
    }
    if (/(calve|calf|heel\s*raise)/.test(normalized)) {
      return "calfraise";
    }
    if (/(\babs?\b|crunch|sit[\s-]*up|\bcore\b)/.test(normalized)) {
      return "abs";
    }
    if (/(lombaire|elevation|back\s*extension|hyper\s*extension)/.test(normalized)) {
      return "backextension";
    }
    return "generic";
  }

  /* -----------------------------------------------------------------------
     Local storage
     Every localStorage access goes through these guarded helpers.
     ----------------------------------------------------------------------- */

  function readStorage(key) {
    try {
      return window.localStorage.getItem(key);
    } catch (error) {
      return null;
    }
  }

  function writeStorage(key, value) {
    try {
      window.localStorage.setItem(key, value);
      return true;
    } catch (error) {
      return false;
    }
  }

  function removeStorage(key) {
    try {
      window.localStorage.removeItem(key);
    } catch (error) {
      // Storage can be unavailable in private browsing or with strict settings.
    }
  }

  function parseJson(raw, fallback) {
    if (typeof raw !== "string") return fallback;
    try {
      const value = JSON.parse(raw);
      return value === undefined || value === null ? fallback : value;
    } catch (error) {
      return fallback;
    }
  }

  function readJson(key, fallback) {
    return parseJson(readStorage(key), fallback);
  }

  function writeJson(key, value) {
    try {
      return writeStorage(key, JSON.stringify(value));
    } catch (error) {
      return false;
    }
  }

  function persistPrograms() {
    return writeJson(STORAGE_KEYS.programs, programs);
  }

  function persistSessions() {
    return writeJson(STORAGE_KEYS.sessions, sessions);
  }

  function persistActive() {
    if (activeWorkout) {
      return writeJson(STORAGE_KEYS.active, activeWorkout);
    }
    removeStorage(STORAGE_KEYS.active);
    return true;
  }

  function persistSettings() {
    return writeJson(STORAGE_KEYS.settings, settings);
  }

  function sanitizeNotes(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    const notes = {};
    Object.keys(value).forEach((date) => {
      if (!isValidDateString(date)) return;
      const text = value[date];
      if (typeof text === "string" && text.trim()) {
        notes[date] = text;
      }
    });
    return notes;
  }

  function readNotes() {
    try {
      return sanitizeNotes(readJson(STORAGE_KEYS.notes, {}));
    } catch (error) {
      return {};
    }
  }

  function writeNotes(notes) {
    try {
      if (Object.keys(notes).length === 0) {
        removeStorage(STORAGE_KEYS.notes);
        return true;
      }
      return writeJson(STORAGE_KEYS.notes, notes);
    } catch (error) {
      return false;
    }
  }

  function saveNote(dateString, text) {
    if (!isValidDateString(dateString)) return false;
    const notes = readNotes();
    if (typeof text === "string" && text.trim()) {
      notes[dateString] = text;
    } else {
      delete notes[dateString];
    }
    return writeNotes(notes);
  }

  function createSeedPrograms() {
    return [
      {
        id: makeId("upper"),
        title: "Upper",
        items: [
          { n: "Bench", w: 67.5, sets: 3 },
          { n: "Lat Pull Down", w: 59, sets: 3 },
          { n: "Lateral raise", w: 10, sets: 2 },
          { n: "Biceps curl", w: 14, sets: 2 },
          { n: "Triceps cable", w: 27, sets: 2 }
        ]
      },
      {
        id: makeId("lower"),
        title: "Lower",
        items: [
          { n: "Squat", w: 77.5, sets: 3 },
          { n: "Leg curl", w: 42.5, sets: 3 },
          { n: "Calve", w: 70, sets: 2 },
          { n: "Abs", w: 0, sets: 2 },
          { n: "Elevation (lombaire)", w: 0, sets: 2 }
        ]
      }
    ];
  }

  function sanitizePrograms(value) {
    if (!Array.isArray(value)) return [];
    const seenIds = new Set();
    const sanitized = [];
    for (const entry of value) {
      if (!entry || typeof entry !== "object") continue;
      let id = typeof entry.id === "string" && entry.id.trim() ? entry.id : makeId("program");
      if (seenIds.has(id)) id = makeId("program");
      seenIds.add(id);
      const title =
        typeof entry.title === "string" && entry.title.trim()
          ? entry.title
          : "My program";
      const items = Array.isArray(entry.items)
        ? entry.items
            .filter((item) => item && typeof item === "object")
            .map((item) => ({
              n: typeof item.n === "string" ? item.n : "",
              w: normalizeWeight(item.w),
              sets: clampInt(item.sets, 1, 6)
            }))
        : [];
      sanitized.push({ id, title, items });
    }
    return sanitized;
  }

  function sanitizeSessions(value) {
    if (!Array.isArray(value)) return [];
    const result = [];
    for (const entry of value) {
      if (!entry || typeof entry !== "object") continue;
      if (!isValidDateString(entry.date)) continue;
      const exercises = Array.isArray(entry.exercises)
        ? entry.exercises
            .filter((exercise) => exercise && typeof exercise === "object")
            .map((exercise) => {
              const sets = Array.isArray(exercise.sets)
                ? exercise.sets
                    .filter((set) => set && typeof set === "object")
                    .map((set) => ({
                      r: set.r === 0 ? 0 : normalizeReps(set.r),
                      w: normalizeWeight(set.w),
                      t:
                        typeof set.t === "string" && /^\d{2}:\d{2}$/.test(set.t)
                          ? set.t
                          : "00:00"
                    }))
                : [];
              return {
                n: typeof exercise.n === "string" ? exercise.n : "Exercise",
                sets
              };
            })
        : [];
      result.push({
        id: typeof entry.id === "string" && entry.id ? entry.id : makeId("session"),
        date: entry.date,
        title:
          typeof entry.title === "string" && entry.title.trim()
            ? entry.title
            : "Workout",
        exercises
      });
    }
    return result;
  }

  function sanitizeTimer(value, breakSeconds) {
    if (!value || typeof value !== "object") return null;
    const maxMs = breakSeconds * 1000;
    const elapsed = clamp(Number(value.elapsed) || 0, 0, maxMs);
    let running = Boolean(value.running);
    let startedAt = Number(value.startedAt);
    if (!Number.isFinite(startedAt) || startedAt <= 0) {
      running = false;
      startedAt = null;
    }
    if (elapsed >= maxMs) {
      return { elapsed: maxMs, running: false, startedAt: null };
    }
    return {
      elapsed,
      running,
      startedAt: running ? startedAt : null
    };
  }

  function sanitizeActive(value, breakSeconds) {
    if (!value || typeof value !== "object") return null;
    const rawExercises = Array.isArray(value.exercises) ? value.exercises : [];
    if (rawExercises.length === 0) return null;
    const exercises = rawExercises
      .filter((exercise) => exercise && typeof exercise === "object")
      .map((exercise) => {
        const setCount = clampInt(exercise.sets, 1, MAX_ACTIVE_SETS);
        const doneRaw = Array.isArray(exercise.done) ? exercise.done : [];
        const done = Array.from({ length: setCount }, (_, index) => {
          const log = doneRaw[index];
          if (!log || typeof log !== "object") return null;
          return {
            r: normalizeReps(log.r),
            w: normalizeWeight(log.w),
            t:
              typeof log.t === "string" && /^\d{2}:\d{2}$/.test(log.t)
                ? log.t
                : "00:00"
          };
        });
        return {
          n:
            typeof exercise.n === "string" && exercise.n.trim()
              ? exercise.n
              : "Exercise",
          w: normalizeWeight(exercise.w),
          sets: setCount,
          done,
          reps: normalizeReps(exercise.reps ?? value.reps ?? 10),
          sourceIndex: Number.isInteger(exercise.sourceIndex)
            ? exercise.sourceIndex
            : null
        };
      });
    if (exercises.length === 0) return null;
    const currentIndex = clampInt(value.currentIndex, 0, exercises.length - 1);
    return {
      id: typeof value.id === "string" && value.id ? value.id : makeId("workout"),
      programId: typeof value.programId === "string" ? value.programId : null,
      title:
        typeof value.title === "string" && value.title.trim()
          ? value.title
          : "Workout",
      date: isValidDateString(value.date) ? value.date : todayLocalDate(),
      currentIndex,
      reps: normalizeReps(value.reps ?? exercises[currentIndex].reps ?? 10),
      break: BREAKS.includes(Number(value.break)) ? Number(value.break) : breakSeconds,
      exercises,
      timer: sanitizeTimer(value.timer, breakSeconds)
    };
  }

  function sanitizeSettings(value) {
    const requested = Number(value && value.break);
    return {
      break: BREAKS.includes(requested) ? requested : DEFAULT_BREAK
    };
  }

  let unreadableData = false;

  // Copies a value that cannot be parsed to a side key before the app can
  // overwrite it. An earlier copy is never replaced.
  function preserveUnreadable(key, isExpected) {
    const raw = readStorage(key);
    if (raw === null || isExpected(parseJson(raw, null))) return;
    let copyKey = `${key}.unreadable`;
    for (let index = 2; ; index += 1) {
      const existing = readStorage(copyKey);
      if (existing === raw) break;
      if (existing === null) {
        writeStorage(copyKey, raw);
        break;
      }
      copyKey = `${key}.unreadable-${index}`;
    }
    unreadableData = true;
  }

  function loadData() {
    preserveUnreadable(STORAGE_KEYS.programs, Array.isArray);
    preserveUnreadable(STORAGE_KEYS.sessions, Array.isArray);
    preserveUnreadable(
      STORAGE_KEYS.notes,
      (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value)
    );
    const storedPrograms = readStorage(STORAGE_KEYS.programs);
    if (storedPrograms === null) {
      programs = createSeedPrograms();
      persistPrograms();
    } else {
      programs = sanitizePrograms(parseJson(storedPrograms, []));
    }

    settings = sanitizeSettings(readJson(STORAGE_KEYS.settings, {}));
    sessions = sanitizeSessions(readJson(STORAGE_KEYS.sessions, []));
    activeWorkout = sanitizeActive(
      readJson(STORAGE_KEYS.active, null),
      settings.break
    );
  }

  /* -----------------------------------------------------------------------
     One-time historical import
     The source history is defined below and merged into the device's existing
     sessions on first launch. The importV1 flag records that the merge has
     completed; a date that already has a session is always left untouched.
     ----------------------------------------------------------------------- */

  const IMPORT_FLAG_V1 = "importV1";

  function historySets(...sets) {
    return sets.map(([weight, reps]) => ({ r: reps, w: weight, t: "00:00" }));
  }

  const HISTORY_SESSIONS_V1 = [
    {
      id: "import-v1-2026-11-05",
      date: "2026-11-05",
      title: "Lower",
      exercises: [
        { n: "Squat", sets: historySets([35, 2]) },
        { n: "Leg curl", sets: historySets([39, 0]) },
        { n: "Calve", sets: historySets([0, 0]) },
        { n: "Abs", sets: historySets([0, 0]) },
        { n: "Elevation (lombaire)", sets: historySets([0, 0]) }
      ]
    },
    {
      id: "import-v1-2026-11-07",
      date: "2026-11-07",
      title: "Upper",
      exercises: [
        { n: "Bench", sets: historySets([67.5, 0]) },
        { n: "Lat Pull Down", sets: historySets([59, 0]) },
        { n: "Lateral raise", sets: historySets([10, 0]) },
        { n: "Biceps curl", sets: historySets([14, 0]) },
        { n: "Triceps cable", sets: historySets([27, 0]) }
      ]
    },
    {
      id: "import-v1-2026-11-10",
      date: "2026-11-10",
      title: "Lower",
      exercises: [
        { n: "Squat", sets: historySets([80, 0]) },
        { n: "Romanian deadlift", sets: historySets([60, 0]) },
        { n: "Calve", sets: historySets([20, 0]) },
        { n: "Abs", sets: historySets([32, 0]) },
        { n: "Elevation (lombaire)", sets: historySets([10, 0]) }
      ]
    },
    {
      id: "import-v1-2026-11-12",
      date: "2026-11-12",
      title: "Upper",
      exercises: [
        { n: "Bench", sets: historySets([90, 8], [90, 8], [90, 6]) },
        { n: "Lat Pull Down", sets: historySets([52, 8], [59, 8], [59, 8]) },
        { n: "Lateral raise", sets: historySets([10, 10], [10, 8]) },
        { n: "Biceps curl", sets: historySets([12, 8], [12, 5]) },
        { n: "Triceps cable", sets: historySets([22.5, 10], [22.5, 10]) },
        { n: "Dorian biceps", sets: historySets([10, 0]) }
      ]
    },
    {
      id: "import-v1-2026-11-14",
      date: "2026-11-14",
      title: "Lower",
      exercises: [
        { n: "Squat", sets: historySets([85, 6], [85, 6], [85, 6]) },
        { n: "Leg curl", sets: historySets([32, 6], [32, 6]) },
        { n: "Calve", sets: historySets([20, 8], [20, 8], [20, 8]) },
        { n: "Abs", sets: historySets([36, 8], [36, 8]) },
        { n: "Elevation (lombaire)", sets: historySets([10, 8], [10, 8]) }
      ]
    },
    {
      id: "import-v1-2026-11-17",
      date: "2026-11-17",
      title: "Upper",
      exercises: [
        { n: "Bench", sets: historySets([72.5, 8], [72.5, 6], [72.5, 6]) },
        { n: "Lat Pull Down", sets: historySets([66, 8], [66, 8], [66, 6]) },
        { n: "Lateral raise", sets: historySets([10, 8], [10, 8]) },
        { n: "Biceps curl", sets: historySets([14, 6], [12, 8]) },
        { n: "Triceps cable", sets: historySets([29.3, 8], [29.3, 4], [27, 3]) }
      ]
    },
    {
      id: "import-v1-2026-11-19",
      date: "2026-11-19",
      title: "Lower",
      exercises: [
        { n: "Squat", sets: historySets([75, 7], [75, 6], [75, 7]) },
        { n: "Leg curl", sets: historySets([18, 7], [18, 8], [18, 6], [25, 1]) },
        { n: "Calve", sets: historySets([25, 8], [30, 8]) },
        { n: "Abs", sets: historySets([50, 8], [54, 8]) },
        { n: "Elevation (lombaire)", sets: historySets([15, 8], [20, 8]) }
      ]
    }
  ];

  function mergeHistory(flag, history) {
    try {
      if (readStorage(flag) !== null) return;

      const rawSessions = readStorage(STORAGE_KEYS.sessions);
      let existingSessions = [];
      if (rawSessions !== null) {
        const parsedSessions = parseJson(rawSessions, null);
        if (!Array.isArray(parsedSessions)) return;
        existingSessions = parsedSessions;
      }

      const existingDates = new Set(
        existingSessions
          .filter((session) => session && typeof session.date === "string")
          .map((session) => session.date)
      );
      const missingSessions = history.filter(
        (session) => !existingDates.has(session.date)
      );

      if (missingSessions.length > 0) {
        const mergedSessions = existingSessions.concat(missingSessions);
        mergedSessions.sort((a, b) =>
          String((a && a.date) || "").localeCompare(String((b && b.date) || ""))
        );
        if (!writeJson(STORAGE_KEYS.sessions, mergedSessions)) return;
      }

      writeStorage(flag, "1");
    } catch (error) {
      // Leave the flag unset so the import can retry on a later launch.
    }
  }

  function importHistoryV1() {
    mergeHistory(IMPORT_FLAG_V1, HISTORY_SESSIONS_V1);
  }

  // The Tuesday 24 Nov lower day that was never logged. Weights follow the
  // previous lower day (19 Nov). A date that already has a session is kept.
  const IMPORT_FLAG_V2 = "importV2";
  const HISTORY_SESSIONS_V2 = [
    {
      id: "import-v2-2026-11-24",
      date: "2026-11-24",
      title: "Lower",
      exercises: [
        { n: "Squat", sets: historySets([75, 7], [75, 6], [75, 7]) },
        { n: "Leg curl", sets: historySets([25, 8], [25, 8], [25, 6]) },
        { n: "Calve", sets: historySets([30, 8], [30, 8]) },
        { n: "Abs", sets: historySets([54, 8], [54, 8]) },
        { n: "Elevation (lombaire)", sets: historySets([20, 8], [20, 8]) }
      ]
    }
  ];

  function importHistoryV2() {
    mergeHistory(IMPORT_FLAG_V2, HISTORY_SESSIONS_V2);
  }

  /* -----------------------------------------------------------------------
     One-time bar-weight migration
     Fresh installs receive the corrected weights from the import above, so
     they only need the barFixV1 marker. Devices that already ran importV1 get
     the 20 kg bar added to old Bench and Squat sets once.
     ----------------------------------------------------------------------- */

  const BAR_FIX_FLAG_V1 = "barFixV1";
  const BAR_WEIGHT_KG = 20;
  const BAR_FIX_DATES = new Set([
    "2026-11-05",
    "2026-11-07",
    "2026-11-10",
    "2026-11-12",
    "2026-11-14",
    "2026-11-17",
    "2026-11-19"
  ]);
  // These values were already recorded as totals with the bar included.
  const BAR_FIX_EXCEPTIONS = new Set([
    "2026-11-07:Bench",
    "2026-11-17:Bench",
    "2026-11-19:Squat"
  ]);

  function needsBarbellWeight(dateString, exerciseName) {
    return (
      BAR_FIX_DATES.has(dateString) &&
      (exerciseName === "Bench" || exerciseName === "Squat") &&
      !BAR_FIX_EXCEPTIONS.has(`${dateString}:${exerciseName}`)
    );
  }

  function fixImportedBarWeightsV1() {
    try {
      if (readStorage(BAR_FIX_FLAG_V1) !== null) return;

      if (readStorage(IMPORT_FLAG_V1) === null) {
        writeStorage(BAR_FIX_FLAG_V1, "1");
        return;
      }

      const rawSessions = readStorage(STORAGE_KEYS.sessions);
      if (rawSessions === null) {
        writeStorage(BAR_FIX_FLAG_V1, "1");
        return;
      }

      const parsedSessions = parseJson(rawSessions, null);
      if (!Array.isArray(parsedSessions)) return;

      let changed = false;
      parsedSessions.forEach((session) => {
        if (!session || typeof session !== "object") return;
        if (!BAR_FIX_DATES.has(session.date)) return;
        if (!Array.isArray(session.exercises)) return;
        session.exercises.forEach((exercise) => {
          if (!exercise || typeof exercise !== "object") return;
          if (!needsBarbellWeight(session.date, exercise.n)) return;
          if (!Array.isArray(exercise.sets)) return;
          exercise.sets.forEach((set) => {
            if (!set || typeof set !== "object") return;
            const weight = Number(set.w);
            if (!Number.isFinite(weight) || weight <= 0) return;
            set.w = Math.round((weight + BAR_WEIGHT_KG) * 100) / 100;
            changed = true;
          });
        });
      });

      if (changed && !writeJson(STORAGE_KEYS.sessions, parsedSessions)) return;
      writeStorage(BAR_FIX_FLAG_V1, "1");
    } catch (error) {
      // Leave the flag unset so the fix can retry on a later launch.
    }
  }

  /* -----------------------------------------------------------------------
     Router and view lifecycle
     ----------------------------------------------------------------------- */

  function routeFromLocation() {
    const raw = String(window.location.hash || "")
      .replace(/^#/, "")
      .replace(/^\/+/, "")
      .trim();
    return VALID_VIEWS.has(raw) ? raw : "list";
  }

  function navigationState(route, depth) {
    return { app: true, route, depth };
  }

  function currentDepth() {
    const depth = Number(history.state && history.state.depth);
    return Number.isInteger(depth) && depth >= 0 ? depth : 0;
  }

  function setInitialRoute() {
    let route = routeFromLocation();
    if (!window.location.hash) {
      route = "list";
    } else if (!VALID_VIEWS.has(window.location.hash.replace(/^#\/?/, ""))) {
      route = "list";
    }
    if (route === "list" && programs.length === 0) {
      editor = createNewEditor();
      route = "program";
    }
    const hash = `#${route}`;
    try {
      const programId = history.state ? history.state.programId : undefined;
      history.replaceState(
        { ...navigationState(route, 0), programId },
        "",
        hash
      );
    } catch (error) {
      window.location.hash = route;
    }
    currentView = null;
  }

  function navigate(view, options = {}) {
    if (!VALID_VIEWS.has(view)) return;
    const { replace = false } = options;
    const route = routeFromLocation();
    if (route === view) {
      return;
    }
    const target = `#${view}`;
    const state = navigationState(view, currentDepth() + 1);
    try {
      if (replace) {
        history.replaceState(state, "", target);
      } else {
        history.pushState(state, "", target);
      }
    } catch (error) {
      window.location.hash = view;
    }
    renderRoute();
  }

  function goBack(fallback = "list") {
    const depth = currentDepth();
    if (history.state && history.state.app === true && depth > 0) {
      history.back();
      return;
    }
    const safeFallback = VALID_VIEWS.has(fallback) ? fallback : "list";
    navigate(safeFallback, { replace: true });
  }

  function scheduleRouteRender() {
    if (routeRenderQueued) return;
    routeRenderQueued = true;
    queueMicrotask(() => {
      routeRenderQueued = false;
      const raw = String(window.location.hash || "").replace(/^#\/?/, "");
      if (raw && !VALID_VIEWS.has(raw)) {
        try {
          history.replaceState(
            navigationState(routeFromLocation(), currentDepth()),
            "",
            "#list"
          );
        } catch (error) {
          // The route fallback still renders even if history cannot be rewritten.
        }
      }
      renderRoute();
    });
  }

  function rememberEditorProgram() {
    if (!editor) return;
    try {
      history.replaceState(
        { ...history.state, programId: editor.id },
        "",
        window.location.hash
      );
    } catch (error) {
      // Without history state the editor falls back to the first program.
    }
  }

  function restoreEditor() {
    const remembered = history.state ? history.state.programId : undefined;
    if (remembered === null) return createNewEditor();
    const program =
      programs.find((entry) => entry.id === remembered) || programs[0];
    return program ? cloneProgramIntoEditor(program) : createNewEditor();
  }

  function renderRoute() {
    stopTimerInterval();
    clearDialTap();
    closeOpenSwipe = null;
    editorUi = null;
    workUi = null;
    inlineExerciseEditor = null;

    let nextView = routeFromLocation();
    const previousView = currentView;

    if (nextView === "list" && programs.length === 0) {
      if (!editor) editor = createNewEditor();
      nextView = "program";
      try {
        history.replaceState(navigationState("program", currentDepth()), "", "#program");
      } catch (error) {
        // In-memory rendering is still correct without a history rewrite.
      }
    }

    if (previousView === "program" && nextView !== "program") {
      editor = null;
    }

    if (nextView === "program" && !editor) {
      editor = restoreEditor();
    }

    if (nextView === "log" && previousView !== "log") {
      initializeCalendar();
    }

    if (previousView !== nextView && previousView !== null) {
      closeDrag();
      swipeState = null;
    }

    currentView = nextView;
    if (nextView === "program") rememberEditorProgram();

    let screen;
    switch (nextView) {
      case "program":
        screen = renderProgramEditor();
        break;
      case "work":
        screen = activeWorkout ? renderActiveWorkout() : renderIdleWorkout();
        break;
      case "log":
        screen = renderCalendarScreen();
        break;
      case "progress":
        screen = renderProgressScreen();
        break;
      case "backup":
        screen = renderBackupScreen();
        break;
      case "list":
      default:
        screen = renderProgramList();
        break;
    }

    if (unreadableData) {
      screen.prepend(
        el("p", {
          class: "backup-message is-error",
          role: "alert",
          text: "Some saved data could not be read. An untouched copy was kept in this browser; do not clear site data."
        })
      );
    }
    appEl.replaceChildren(screen);
    pendingExpandedSessionId = null;
    document.title = `${VIEW_TITLES[nextView] || APP_NAME} — ${APP_NAME}`;

    if (nextView === "work" && activeWorkout) {
      syncWakeForActiveWorkout();
      startTimerIntervalIfNeeded();
    } else {
      releaseWakeLock();
    }

    closeModal();
    updateResumeBubble();

    try {
      window.scrollTo({ top: 0, left: 0, behavior: "auto" });
    } catch (error) {
      window.scrollTo(0, 0);
    }
  }

  /* -----------------------------------------------------------------------
     Program list
     ----------------------------------------------------------------------- */

  function renderProgramList() {
    const screen = el("main", { class: "screen screen-list" });

    const header = el(
      "header",
      { class: "list-top" },
      el(
        "div",
        { class: "list-heading" },
        el("p", { class: "eyebrow", text: "Workout Tracker" }),
        el("h1", { class: "page-title", text: "Programs" })
      ),
      el(
        "nav",
        { class: "header-actions", "aria-label": "Quick links" },
        iconButton("dumbbell", "Open workout", () => navigate("work")),
        iconButton("calendar", "Open training calendar", () => navigate("log")),
        iconButton("trendingUp", "Open progress", () => navigate("progress")),
        iconButton("download", "Backup & merge", () => navigate("backup"))
      )
    );

    const list = el("section", {
      class: "program-list",
      "aria-label": "Saved programs"
    });

    programs.forEach((program) => {
      const count = program.items.length;
      const card = el(
        "button",
        {
          class: "program-card",
          type: "button",
          "aria-label": `Edit ${program.title}, ${count} ${pluralize(count, "exercise")}`
        },
        el(
          "span",
          { class: "program-card-copy" },
          el("span", { class: "program-card-title", text: program.title }),
          el("span", {
            class: "program-card-meta",
            text: `${count} ${pluralize(count, "exercise")}`
          })
        ),
        el(
          "span",
          { class: "program-card-chevron", "aria-hidden": "true" },
          makeIcon("chevronRight")
        )
      );
      card.addEventListener("click", () => openProgramEditor(program));
      list.append(card);
    });

    const addButton = el(
      "button",
      {
        class: "add-program",
        type: "button",
        "aria-label": "Add a new program"
      },
      makeIcon("plus"),
      el("span", { text: "Add a new program" })
    );
    addButton.addEventListener("click", () => {
      editor = createNewEditor();
      navigate("program");
    });

    const scroller = el("div", { class: "list-scroll" }, list, addButton);
    screen.append(header, scroller, createChangelog());
    return screen;
  }

  function createChangelog() {
    const bodyId = makeId("changelog");
    const toggle = el("button", {
      class: "version-toggle",
      type: "button",
      text: `Version ${CHANGELOG[0].version}`,
      "aria-expanded": "false",
      "aria-controls": bodyId
    });
    const body = el(
      "div",
      { class: "changelog", id: bodyId, hidden: true },
      el("h2", { class: "changelog-title", text: "Changelog" }),
      el(
        "ul",
        { class: "changelog-list" },
        ...CHANGELOG.map((entry) =>
          el(
            "li",
            {},
            el("span", { class: "changelog-version", text: `${entry.version} · ${entry.date}` }),
            el("span", { text: entry.text })
          )
        )
      )
    );
    toggle.addEventListener("click", () => {
      body.hidden = !body.hidden;
      toggle.setAttribute("aria-expanded", body.hidden ? "false" : "true");
    });
    return el("footer", { class: "app-version" }, toggle, body);
  }

  /* -----------------------------------------------------------------------
     Program editor
     ----------------------------------------------------------------------- */

  function cloneProgramIntoEditor(program) {
    return {
      id: program.id,
      title: program.title,
      items: program.items.map((item) => ({
        key: makeId("row"),
        n: item.n,
        w: normalizeWeight(item.w),
        sets: clampInt(item.sets, 1, 6)
      })),
      originalSignature: programSignature(program.title, program.items),
      backWasAvailable: programs.length > 0
    };
  }

  function createNewEditor() {
    return {
      id: null,
      title: "My program",
      items: [],
      originalSignature: null,
      backWasAvailable: programs.length > 0
    };
  }

  function normalizedTitle(value) {
    const title = String(value || "").trim();
    return title || "My program";
  }

  function editorItemsForSignature() {
    if (!editor) return [];
    return editor.items.map((item) => ({
      n: String(item.n ?? ""),
      w: normalizeWeight(item.w),
      sets: clampInt(item.sets, 1, 6)
    }));
  }

  function currentEditorSignature() {
    if (!editor) return "";
    return programSignature(editor.title, editorItemsForSignature());
  }

  function programSignature(title, items) {
    return JSON.stringify({
      title: String(title ?? ""),
      items: items.map((item) => ({
        n: String(item.n ?? ""),
        w: normalizeWeight(item.w),
        sets: clampInt(item.sets, 1, 6)
      }))
    });
  }

  function isEditorDirty() {
    if (!editor || editor.originalSignature === null) return true;
    return currentEditorSignature() !== editor.originalSignature;
  }

  function updateEditorControls() {
    if (!editorUi || !editor) return;
    const dirty = isEditorDirty();
    editorUi.saveButton.disabled = !dirty;
    editorUi.saveButton.textContent = dirty ? "Save program" : "Saved";
    editorUi.startButton.disabled = editor.items.length === 0;
    if (editorUi.backButton) {
      editorUi.backButton.hidden = !(programs.length > 0);
    }
    updateHandleLabels();
  }

  function updateHandleLabels() {
    if (!editorUi || !editor) return;
    const rows = Array.from(editorUi.list.querySelectorAll(".exercise-row"));
    rows.forEach((row, index) => {
      const handle = row.querySelector(".drag-handle");
      const nameInput = row.querySelector(".exercise-name");
      if (!handle) return;
      const name = (nameInput && nameInput.value.trim()) || "exercise";
      handle.setAttribute(
        "aria-label",
        `Reorder ${name}, position ${index + 1} of ${rows.length}. Drag, or use the arrow keys.`
      );
      handle.dataset.index = String(index);
    });
  }

  function renderProgramEditor() {
    const screen = el("main", { class: "screen screen-editor" });

    const top = el("header", { class: "editor-top" });
    const backButton = makeBackButton("list");
    backButton.hidden = programs.length === 0;
    top.append(backButton);
    screen.append(top);

    screen.append(el("h1", { class: "sr-only", text: "Edit program" }));

    const titleInput = el("input", {
      class: "editor-title",
      type: "text",
      value: editor.title,
      placeholder: "My program",
      maxlength: "70",
      "aria-label": "Program title",
      autocomplete: "off",
      spellcheck: "false"
    });
    titleInput.addEventListener("input", () => {
      editor.title = titleInput.value;
      updateEditorControls();
    });
    titleInput.addEventListener("blur", () => {
      editor.title = normalizedTitle(titleInput.value);
      titleInput.value = editor.title;
      updateEditorControls();
    });
    screen.append(titleInput);

    const list = el("div", {
      class: "exercise-list",
      role: "list",
      "aria-label": "Exercises"
    });
    editor.items.forEach((item) => {
      list.append(createExerciseRow(item));
    });
    screen.append(list);

    const addExercise = el(
      "button",
      {
        class: "add-exercise",
        type: "button",
        "aria-label": "Add exercise"
      },
      makeIcon("plus"),
      el("span", { text: "Add exercise" })
    );
    addExercise.addEventListener("click", () => {
      const item = {
        key: makeId("row"),
        n: "",
        w: 0,
        sets: 3
      };
      editor.items.push(item);
      const row = createExerciseRow(item);
      list.append(row);
      updateEditorControls();
      window.requestAnimationFrame(() => {
        const input = row.querySelector(".exercise-name");
        if (input) input.focus();
      });
      announce(
        `Exercise added. ${editor.items.length} ${pluralize(editor.items.length, "exercise")}.`
      );
    });
    screen.append(addExercise);

    const saveButton = el("button", {
      class: "btn btn-secondary",
      type: "button",
      text: "Saved"
    });
    saveButton.addEventListener("click", saveEditorProgram);

    const startButton = el("button", {
      class: "btn btn-primary",
      type: "button",
      text: "Start workout"
    });
    startButton.addEventListener("click", startWorkoutFromEditor);

    const bottom = el(
      "footer",
      { class: "editor-bottom" },
      el("div", { class: "editor-actions" }, saveButton, startButton)
    );
    screen.append(bottom);

    editorUi = {
      screen,
      titleInput,
      list,
      backButton,
      saveButton,
      startButton,
      addExercise
    };

    updateEditorControls();
    return screen;
  }

  function createExerciseRow(item) {
    const row = el("div", {
      class: "exercise-row",
      role: "listitem",
      dataset: { key: item.key }
    });

    const handle = el(
      "button",
      {
        class: "drag-handle",
        type: "button",
        "aria-label": "Reorder exercise",
        "aria-keyshortcuts": "ArrowUp ArrowDown"
      },
      makeIcon("grip")
    );
    handle.addEventListener("pointerdown", (event) => {
      beginRowDrag(event, handle, row);
    });
    handle.addEventListener("keydown", (event) => {
      if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
      event.preventDefault();
      moveRowWithKeyboard(event.key === "ArrowUp" ? -1 : 1, item.key, handle);
    });

    const nameInput = el("input", {
      class: "exercise-name",
      type: "text",
      value: item.n,
      placeholder: "Exercise name",
      "aria-label": "Exercise name",
      maxlength: "80",
      autocomplete: "off",
      spellcheck: "false"
    });
    nameInput.addEventListener("input", () => {
      item.n = nameInput.value;
      updateEditorControls();
    });

    const remove = el(
      "button",
      {
        class: "row-remove",
        type: "button",
        "aria-label": "Remove exercise"
      },
      makeIcon("x")
    );
    remove.addEventListener("click", () => {
      removeExercise(item.key);
    });

    row.append(handle, nameInput, remove);
    return row;
  }

  function removeExercise(key) {
    if (!editor || !editorUi) return;
    const index = editor.items.findIndex((item) => item.key === key);
    if (index < 0) return;
    const [removed] = editor.items.splice(index, 1);
    const row = editorUi.list.querySelector(`.exercise-row[data-key="${cssEscape(key)}"]`);
    if (row) row.remove();
    updateEditorControls();
    announce(
      `${removed && removed.n ? removed.n : "Exercise"} removed. ${editor.items.length} remaining.`
    );
  }

  function cssEscape(value) {
    if (globalThis.CSS && typeof globalThis.CSS.escape === "function") {
      return globalThis.CSS.escape(String(value));
    }
    return String(value).replace(/["\\]/g, "\\$&");
  }

  function openProgramEditor(program) {
    editor = cloneProgramIntoEditor(program);
    navigate("program");
  }

  function saveEditorProgram() {
    if (!editor) return;
    const title = normalizedTitle(editor.title);
    if (title !== editor.title) {
      editor.title = title;
      if (editorUi && editorUi.titleInput) editorUi.titleInput.value = title;
    }

    const items = editor.items.map((item) => ({
      n: String(item.n ?? ""),
      w: normalizeWeight(item.w),
      sets: clampInt(item.sets, 1, 6)
    }));

    if (editor.id) {
      const index = programs.findIndex((program) => program.id === editor.id);
      if (index >= 0) {
        programs[index] = { id: editor.id, title, items };
      } else {
        programs.push({ id: editor.id, title, items });
      }
    } else {
      editor.id = makeId("program");
      const newProgram = { id: editor.id, title, items };
      programs.push(newProgram);
    }

    persistPrograms();
    rememberEditorProgram();
    editor.originalSignature = programSignature(editor.title, editor.items);
    editor.backWasAvailable = programs.length > 0;

    if (activeWorkout && activeWorkout.programId === editor.id) {
      activeWorkout.title = title;
      persistActive();
    }

    updateEditorControls();
    announce("Program saved.");
  }

  function startWorkoutFromEditor() {
    if (!editor || editor.items.length === 0) return;
    const title = normalizedTitle(editor.title);
    const items = editor.items.map((item, index) => ({
      n: String(item.n ?? "").trim() || "Exercise",
      w: normalizeWeight(item.w),
      sets: clampInt(item.sets, 1, 6),
      sourceIndex: index
    }));
    const source = { programId: editor.id, title, items };
    const logged = countActiveLoggedSets();
    if (logged > 0) {
      showReplaceWorkoutConfirm(source, logged);
      return;
    }
    startWorkout(source);
  }

  function countActiveLoggedSets() {
    if (!activeWorkout) return 0;
    return activeWorkout.exercises.reduce(
      (total, exercise) => total + exercise.done.filter(Boolean).length,
      0
    );
  }

  function showReplaceWorkoutConfirm(source, logged) {
    if (!editorUi) return;
    const existing = editorUi.screen.querySelector(".replace-confirm");
    if (existing) existing.remove();
    const cancelButton = el("button", {
      class: "btn btn-secondary",
      type: "button",
      text: "Cancel"
    });
    const replaceButton = el("button", {
      class: "btn btn-primary",
      type: "button",
      text: "Discard and start"
    });
    const card = el(
      "section",
      { class: "backup-card replace-confirm", role: "alert" },
      el("h2", { class: "backup-section-title", text: "Replace active workout?" }),
      el("p", {
        class: "backup-copy",
        text: `${activeWorkout.title} is still in progress. Starting a new workout discards ${logged} logged ${pluralize(logged, "set")}.`
      }),
      el("div", { class: "backup-apply" }, cancelButton, replaceButton)
    );
    cancelButton.addEventListener("click", () => card.remove());
    replaceButton.addEventListener("click", () => startWorkout(source));
    editorUi.screen.querySelector(".editor-bottom").before(card);
    card.scrollIntoView({ block: "nearest" });
    cancelButton.focus();
  }

  function beginRowDrag(event, handle, row) {
    if (!editor || !editorUi) return;
    if (event.pointerType === "mouse" && event.button !== 0) return;
    if (event.isPrimary === false) return;
    if (dragState) return;

    event.preventDefault();
    try {
      handle.focus({ preventScroll: true });
    } catch (error) {
      handle.focus();
    }

    const key = row.dataset.key;
    const item = editor.items.find((entry) => entry.key === key);
    if (!item) return;

    const startY = event.clientY;
    let adjustment = 0;
    const pointerId = event.pointerId;

    dragState = {
      pointerId,
      key,
      row,
      handle,
      startY,
      adjustment,
      active: true,
      onMove: null,
      onEnd: null,
      onCancel: null
    };

    row.classList.add("is-dragging");
    document.body.classList.add("is-reordering");

    const positionRow = (clientY) => {
      const delta = clientY - startY + dragState.adjustment;
      row.style.transform = `translateY(${delta}px)`;
    };

    const move = (moveEvent) => {
      if (!dragState || moveEvent.pointerId !== pointerId) return;
      if (moveEvent.cancelable) moveEvent.preventDefault();
      positionRow(moveEvent.clientY);

      let guard = 0;
      while (guard < 20) {
        guard += 1;
        const rows = Array.from(editorUi.list.querySelectorAll(".exercise-row"));
        const rowIndex = rows.indexOf(row);
        const rect = row.getBoundingClientRect();
        const rowCenter = rect.top + rect.height / 2;

        if (rowIndex < 0) break;

        if (rowIndex < rows.length - 1) {
          const nextRow = rows[rowIndex + 1];
          const nextRect = nextRow.getBoundingClientRect();
          const nextCenter = nextRect.top + nextRect.height / 2;
          if (rowCenter > nextCenter) {
            const beforeTop = row.getBoundingClientRect().top;
            nextRow.after(row);
            swapEditorItems(key, 1);
            const afterTop = row.getBoundingClientRect().top;
            dragState.adjustment += beforeTop - afterTop;
            positionRow(moveEvent.clientY);
            continue;
          }
        }

        if (rowIndex > 0) {
          const previousRow = rows[rowIndex - 1];
          const previousRect = previousRow.getBoundingClientRect();
          const previousCenter = previousRect.top + previousRect.height / 2;
          if (rowCenter < previousCenter) {
            const beforeTop = row.getBoundingClientRect().top;
            previousRow.before(row);
            swapEditorItems(key, -1);
            const afterTop = row.getBoundingClientRect().top;
            dragState.adjustment += beforeTop - afterTop;
            positionRow(moveEvent.clientY);
            continue;
          }
        }

        break;
      }

      updateEditorControls();
    };

    const finish = (cancel = false) => {
      if (!dragState) return;
      document.removeEventListener("pointermove", move);
      document.removeEventListener("pointerup", end);
      document.removeEventListener("pointercancel", cancelDrag);
      row.style.transform = "";
      row.classList.remove("is-dragging");
      document.body.classList.remove("is-reordering");
      const movedName =
        (row.querySelector(".exercise-name") &&
          row.querySelector(".exercise-name").value.trim()) ||
        "Exercise";
      dragState = null;
      updateEditorControls();
      const index = editor.items.findIndex((entry) => entry.key === key);
      if (!cancel) {
        announce(`${movedName} moved to position ${index + 1}.`);
      }
      try {
        handle.focus({ preventScroll: true });
      } catch (error) {
        handle.focus();
      }
    };

    const end = (upEvent) => {
      if (!dragState || upEvent.pointerId !== pointerId) return;
      finish(false);
    };

    const cancelDrag = (cancelEvent) => {
      if (!dragState || cancelEvent.pointerId !== pointerId) return;
      finish(true);
    };

    dragState.onMove = move;
    dragState.onEnd = end;
    dragState.onCancel = cancelDrag;
    document.addEventListener("pointermove", move, { passive: false });
    document.addEventListener("pointerup", end);
    document.addEventListener("pointercancel", cancelDrag);
  }

  function swapEditorItems(key, direction) {
    const index = editor.items.findIndex((item) => item.key === key);
    const target = index + direction;
    if (index < 0 || target < 0 || target >= editor.items.length) return;
    const [item] = editor.items.splice(index, 1);
    editor.items.splice(target, 0, item);
  }

  function closeDrag() {
    if (!dragState) return;
    if (dragState.onMove) {
      document.removeEventListener("pointermove", dragState.onMove);
    }
    if (dragState.onEnd) {
      document.removeEventListener("pointerup", dragState.onEnd);
    }
    if (dragState.onCancel) {
      document.removeEventListener("pointercancel", dragState.onCancel);
    }
    dragState.row.style.transform = "";
    dragState.row.classList.remove("is-dragging");
    document.body.classList.remove("is-reordering");
    dragState = null;
  }

  function moveRowWithKeyboard(direction, key, handle) {
    if (!editor || !editorUi) return;
    const index = editor.items.findIndex((item) => item.key === key);
    const target = index + direction;
    if (index < 0 || target < 0 || target >= editor.items.length) {
      announce(direction < 0 ? "Already first." : "Already last.");
      return;
    }
    const row = handle.closest(".exercise-row");
    if (!row) return;
    if (direction < 0) {
      row.previousElementSibling.before(row);
    } else {
      row.nextElementSibling.after(row);
    }
    swapEditorItems(key, direction);
    updateEditorControls();
    try {
      handle.focus({ preventScroll: true });
    } catch (error) {
      handle.focus();
    }
    const name =
      (row.querySelector(".exercise-name") &&
        row.querySelector(".exercise-name").value.trim()) ||
      "Exercise";
    announce(`${name} moved to position ${target + 1} of ${editor.items.length}.`);
  }

  /* -----------------------------------------------------------------------
     Workout
     ----------------------------------------------------------------------- */

  function makeActiveExercise(item, index) {
    const setCount = clampInt(item.sets, 1, 6);
    return {
      n: String(item.n ?? "").trim() || "Exercise",
      w: normalizeWeight(item.w),
      sets: setCount,
      done: Array.from({ length: setCount }, () => null),
      reps: 10,
      sourceIndex: Number.isInteger(item.sourceIndex) ? item.sourceIndex : index
    };
  }

  function startWorkout(source) {
    const items = Array.isArray(source.items) ? source.items : [];
    if (items.length === 0) return;
    stopTimerInterval();
    clearDialTap();
    activeWorkout = {
      id: makeId("workout"),
      programId: source.programId || null,
      title: normalizedTitle(source.title),
      date: todayLocalDate(),
      currentIndex: 0,
      reps: 10,
      break: BREAKS.includes(settings.break) ? settings.break : DEFAULT_BREAK,
      exercises: items.map(makeActiveExercise),
      timer: null
    };
    persistActive();
    announce(`Workout started: ${activeWorkout.title}.`);
    if (routeFromLocation() === "work") {
      renderRoute();
    } else {
      navigate("work");
    }
  }

  function startWorkoutFromProgram(program) {
    startWorkout({
      programId: program.id,
      title: program.title,
      items: program.items.map((item, index) => ({
        n: item.n,
        w: item.w,
        sets: item.sets,
        sourceIndex: index
      }))
    });
  }

  function renderIdleWorkout() {
    const screen = el("main", { class: "screen screen-work-idle" });
    const wrap = el("div", { class: "idle-wrap" });

    wrap.append(el("h1", { class: "idle-title", text: "Choose program to start" }));

    const disc = el(
      "button",
      {
        class: "idle-disc",
        type: "button",
        "aria-label": "Choose a program from the program list"
      },
      makeIcon("dumbbell")
    );
    disc.addEventListener("click", () => navigate("list"));
    wrap.append(disc);

    const pillList = el("div", {
      class: "idle-programs",
      "aria-label": "Start a workout"
    });
    programs.forEach((program) => {
      const pill = el("button", {
        class: "program-pill",
        type: "button",
        text: program.title,
        "aria-label": `Start ${program.title} workout`
      });
      pill.addEventListener("click", () => startWorkoutFromProgram(program));
      pillList.append(pill);
    });
    wrap.append(pillList);
    screen.append(wrap);
    return screen;
  }

  function renderActiveWorkout() {
    if (!activeWorkout) return renderIdleWorkout();

    activeWorkout.currentIndex = clampInt(
      activeWorkout.currentIndex,
      0,
      activeWorkout.exercises.length - 1
    );
    const exerciseIndex = activeWorkout.currentIndex;
    const exercise = activeWorkout.exercises[exerciseIndex];
    activeWorkout.reps = normalizeReps(activeWorkout.reps || exercise.reps || 10);
    exercise.reps = activeWorkout.reps;

    const screen = el("main", { class: "screen screen-work-active" });

    const topbar = el("header", { class: "work-topbar" });
    const breakSwitch = el("div", {
      class: "break-switch",
      role: "group",
      "aria-label": "Rest break length"
    });
    const breakButtons = [];
    BREAKS.forEach((seconds) => {
      const selected = settings.break === seconds;
      const button = el("button", {
        class: `break-option${selected ? " is-selected" : ""}`,
        type: "button",
        text: `${seconds}s`,
        "aria-pressed": selected ? "true" : "false",
        "aria-label": `${seconds} second rest break`
      });
      button.addEventListener("click", () => selectBreak(seconds));
      breakButtons.push(button);
      breakSwitch.append(button);
    });

    const menuWrap = el("div", { class: "work-menu" });
    const menuButton = iconButton("menu", "Open menu", null, "work-menu-toggle");
    menuButton.setAttribute("aria-haspopup", "true");
    menuButton.setAttribute("aria-expanded", "false");
    const topActions = el("nav", {
      class: "work-top-actions",
      "aria-label": "Workout actions",
      hidden: ""
    });
    const editButton = iconButton("pencil", "Edit program", () =>
      openActiveProgramEditor()
    );
    const calendarButton = iconButton("calendar", "Open training calendar", () =>
      navigate("log")
    );
    const progressButton = iconButton("trendingUp", "Open progress", () =>
      navigate("progress")
    );
    topActions.append(editButton, calendarButton, progressButton);
    let menuOutside = null;
    const setMenuOpen = (open) => {
      topActions.hidden = !open;
      menuButton.setAttribute("aria-expanded", open ? "true" : "false");
      menuButton.setAttribute("aria-label", open ? "Close menu" : "Open menu");
      if (menuOutside) document.removeEventListener("pointerdown", menuOutside, true);
      menuOutside = null;
      if (open) {
        menuOutside = (event) => {
          if (!menuWrap.isConnected) {
            document.removeEventListener("pointerdown", menuOutside, true);
            return;
          }
          if (!menuWrap.contains(event.target)) setMenuOpen(false);
        };
        document.addEventListener("pointerdown", menuOutside, true);
      }
    };
    menuButton.addEventListener("click", () => setMenuOpen(topActions.hidden));
    menuWrap.append(menuButton, topActions);
    const quitIconButton = iconButton("x", "Quit workout", () =>
      showEndWorkoutConfirm("quit"), "work-quit-btn"
    );
    topbar.append(breakSwitch, quitIconButton, menuWrap);
    screen.append(topbar);

    const main = el("div", { class: "work-main" });
    main.append(el("h1", { class: "work-exercise-name", text: exercise.n }));

    const timerEl = el("div", {
      class: "work-timer",
      role: "timer",
      "aria-label": "Rest timer",
      text: "0:00"
    });
    main.append(timerEl);

    const dialSvg = createDialSvg();
    const dial = el("button", {
      class: "dial",
      type: "button",
      "aria-label":
        "Rest timer. Tap to start, pause or resume. Double tap to reset."
    });
    const dialCenter = el("span", { class: "dial-center" });
    dialCenter.append(makeExerciseArt(exercise.n));
    dial.append(dialSvg.svg, dialCenter);
    dial.addEventListener("click", handleDialClick);
    main.append(dial);

    const card = el("section", {
      class: "work-card",
      "aria-label": `${exercise.n} sets`
    });

    const weightRow = el("div", { class: "weight-row" });
    const weightInput = el("input", {
      class: "weight-input",
      type: "number",
      inputmode: "decimal",
      min: "0",
      max: "1000",
      step: "0.5",
      placeholder: "Body weight",
      "aria-label": `Weight for ${exercise.n} in kilograms; leave blank for body weight`,
      autocomplete: "off"
    });
    if (exercise.w > 0) weightInput.value = formatNumber(exercise.w);
    const weightUnit = el("span", {
      class: `weight-unit${exercise.w > 0 ? " is-visible" : ""}`,
      "aria-hidden": "true",
      text: "kg"
    });
    weightRow.append(weightInput, weightUnit);
    weightInput.addEventListener("input", () => {
      const parsed = weightInput.value === "" ? 0 : Number(weightInput.value);
      exercise.w = normalizeWeight(parsed);
      weightUnit.classList.toggle("is-visible", exercise.w > 0);
      persistActive();
      writeWeightBackToProgram(exercise);
    });
    weightInput.addEventListener("blur", () => {
      if (weightInput.value !== "") {
        weightInput.value = exercise.w > 0 ? formatNumber(exercise.w) : "";
      }
      weightUnit.classList.toggle("is-visible", exercise.w > 0);
    });
    card.append(weightRow);

    const setsGrid = createSetsGrid(exercise, exerciseIndex);
    card.append(setsGrid);

    const addSetButton = el(
      "button",
      { class: "set-tool", type: "button", "aria-label": "Add a set" },
      makeIcon("plus"),
      el("span", { text: "Add set" })
    );
    const removeSetButton = el(
      "button",
      { class: "set-tool", type: "button", "aria-label": "Remove the last set" },
      makeIcon("minus"),
      el("span", { text: "Remove set" })
    );
    addSetButton.disabled = exercise.sets >= MAX_ACTIVE_SETS;
    removeSetButton.disabled = exercise.sets <= 1 || Boolean(exercise.done[exercise.sets - 1]);
    addSetButton.addEventListener("click", () => {
      exercise.sets += 1;
      exercise.done.push(null);
      persistActive();
      renderRoute();
      announce(`Set ${exercise.sets} added.`);
    });
    removeSetButton.addEventListener("click", () => {
      if (exercise.sets <= 1 || exercise.done[exercise.sets - 1]) return;
      exercise.sets -= 1;
      exercise.done.pop();
      persistActive();
      renderRoute();
      announce(`Set removed. ${exercise.sets} sets.`);
    });
    card.append(el("div", { class: "set-tools" }, removeSetButton, addSetButton));

    const repsRow = el("div", { class: "reps-row" });
    repsRow.append(el("span", { class: "reps-label", text: "Reps" }));
    const stepper = el("div", { class: "stepper" });
    const minusButton = el(
      "button",
      {
        class: "step-btn",
        type: "button",
        "aria-label": "Decrease reps"
      },
      makeIcon("minus")
    );
    const repsInput = el("input", {
      class: "reps-input",
      type: "number",
      inputmode: "numeric",
      min: "1",
      max: "999",
      step: "1",
      value: String(activeWorkout.reps),
      "aria-label": "Reps per set"
    });
    const plusButton = el(
      "button",
      {
        class: "step-btn",
        type: "button",
        "aria-label": "Increase reps"
      },
      makeIcon("plus")
    );
    stepper.append(minusButton, repsInput, plusButton);
    repsRow.append(stepper);
    card.append(repsRow);
    main.append(card);

    const programName = el("p", {
      class: "work-program-name",
      text: activeWorkout.title
    });
    main.append(programName);

    const bottom = el("footer", { class: "work-bottom" });
    const previousButton = el(
      "button",
      {
        class: "btn btn-secondary prev-button",
        type: "button",
        "aria-label": "Previous exercise"
      },
      makeIcon("chevronLeft"),
      el("span", { text: "Prev" })
    );
    previousButton.disabled = exerciseIndex === 0;
    previousButton.addEventListener("click", () => changeExercise(-1, false));
    const isLast = exerciseIndex === activeWorkout.exercises.length - 1;
    const nextButton = el(
      "button",
      {
        class: "btn btn-primary next-button",
        type: "button",
        text: isLast ? "Finish workout" : "Next exercise"
      },
      makeIcon(isLast ? "check" : "chevronRight")
    );
    nextButton.addEventListener("click", () => {
      if (isLast) {
        showEndWorkoutConfirm("finish");
      } else {
        changeExercise(1, false);
      }
    });
    bottom.append(previousButton, nextButton);
    screen.append(main, bottom);

    workUi = {
      screen,
      timerEl,
      dial,
      progressCircle: dialSvg.progress,
      breakButtons,
      weightInput,
      weightUnit,
      setsGrid,
      repsInput,
      minusButton,
      plusButton,
      exerciseIndex
    };

    const paintReps = () => {
      const value = normalizeReps(activeWorkout.reps);
      if (document.activeElement !== repsInput) {
        repsInput.value = String(value);
      }
      minusButton.disabled = value <= 1;
      plusButton.disabled = value >= 999;
    };

    const applyReps = (value, updateInput = true) => {
      activeWorkout.reps = normalizeReps(value);
      exercise.reps = activeWorkout.reps;
      persistActive();
      if (updateInput) repsInput.value = String(activeWorkout.reps);
      paintReps();
    };

    minusButton.addEventListener("click", () => {
      applyReps(activeWorkout.reps - 1);
    });
    plusButton.addEventListener("click", () => {
      applyReps(activeWorkout.reps + 1);
    });
    repsInput.addEventListener("input", () => {
      if (repsInput.value === "") return;
      const value = Number(repsInput.value);
      if (Number.isFinite(value) && value >= 1 && value <= 999) {
        activeWorkout.reps = clampInt(value, 1, 999);
        exercise.reps = activeWorkout.reps;
        persistActive();
        paintReps();
      }
    });
    repsInput.addEventListener("blur", () => {
      if (String(repsInput.value).trim() === "") {
        repsInput.value = String(activeWorkout.reps);
        paintReps();
        return;
      }
      const value = clampInt(repsInput.value, 1, 999);
      applyReps(value);
    });
    paintReps();

    bindWorkoutSwipe(main);

    if (activeWorkout.timer && activeWorkout.timer.running) {
      const elapsed = getTimerElapsedMs(activeWorkout.timer);
      if (elapsed >= getBreakMs()) {
        activeWorkout.timer.elapsed = getBreakMs();
        activeWorkout.timer.running = false;
        activeWorkout.timer.startedAt = null;
        persistActive();
      }
    }
    paintTimer();

    return screen;
  }

  function createDialSvg() {
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("viewBox", "0 0 240 240");
    svg.setAttribute("class", "dial-svg");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("focusable", "false");

    const track = document.createElementNS(SVG_NS, "circle");
    track.setAttribute("class", "dial-track");
    track.setAttribute("cx", "120");
    track.setAttribute("cy", "120");
    track.setAttribute("r", "112");

    const progress = document.createElementNS(SVG_NS, "circle");
    progress.setAttribute("class", "dial-progress");
    progress.setAttribute("cx", "120");
    progress.setAttribute("cy", "120");
    progress.setAttribute("r", "112");
    progress.setAttribute("pathLength", "1");
    progress.style.strokeDasharray = "1";
    progress.style.strokeDashoffset = "1";
    progress.style.opacity = "0";

    svg.append(track, progress);
    return { svg, progress };
  }

  function getCurrentSetIndex(exercise) {
    return exercise.done.findIndex((entry) => !entry);
  }

  function setBoxLabel(exercise, index, log, currentIndex) {
    const base = `Set ${index + 1}`;
    if (log) {
      return `${base}, logged, ${log.r} reps at ${
        log.w > 0 ? `${formatNumber(log.w)} kilograms` : "body weight"
      }`;
    }
    if (index === currentIndex) return `${base}, next set, not logged`;
    return `${base}, not logged`;
  }

  function createSetsGrid(exercise, exerciseIndex) {
    const grid = el("div", {
      class: "sets-grid",
      role: "group",
      "aria-label": "Set logging"
    });
    grid.style.setProperty("--set-count", String(Math.min(exercise.sets, 6)));

    for (let index = 0; index < exercise.sets; index += 1) {
      const cell = el("div", { class: "set-cell" });
      const box = el("button", {
        class: "set-box",
        type: "button",
        "data-set-index": String(index)
      });
      box.addEventListener("animationend", () => {
        box.classList.remove("pop");
      });
      box.addEventListener("click", () => {
        toggleSet(exerciseIndex, index);
      });
      const logLabel = el("span", { class: "set-log", "aria-hidden": "true" });
      cell.append(box, logLabel);
      grid.append(cell);
    }

    refreshSetGrid(grid, exercise);
    return grid;
  }

  function refreshSetGrid(grid, exercise, popIndex = null) {
    if (!grid) return;
    const currentIndex = getCurrentSetIndex(exercise);
    const boxes = grid.querySelectorAll(".set-box");
    boxes.forEach((box, index) => {
      const log = exercise.done[index];
      const isCurrent = index === currentIndex && !log;
      box.classList.toggle("is-done", Boolean(log));
      box.classList.toggle("is-current", isCurrent);
      box.setAttribute("aria-pressed", log ? "true" : "false");
      box.setAttribute("aria-label", setBoxLabel(exercise, index, log, currentIndex));
      clearNode(box);
      if (log) {
        box.append(makeIcon("check"));
      } else {
        box.append(document.createTextNode(String(index + 1)));
      }
      const label = box.parentElement
        ? box.parentElement.querySelector(".set-log")
        : null;
      if (label) label.textContent = log ? String(log.r) : "";
      if (index === popIndex) {
        box.classList.remove("pop");
        void box.offsetWidth;
        box.classList.add("pop");
      }
    });
  }

  function toggleSet(exerciseIndex, setIndex) {
    if (!activeWorkout || !workUi) return;
    if (exerciseIndex !== activeWorkout.currentIndex) return;
    const exercise = activeWorkout.exercises[exerciseIndex];
    if (!exercise || setIndex < 0 || setIndex >= exercise.sets) return;
    if (exercise.done[setIndex]) {
      exercise.done[setIndex] = null;
    } else {
      exercise.reps = activeWorkout.reps;
      exercise.done[setIndex] = {
        r: normalizeReps(activeWorkout.reps),
        w: normalizeWeight(exercise.w),
        t: formatClock()
      };
    }
    persistActive();
    refreshSetGrid(workUi.setsGrid, exercise, exercise.done[setIndex] ? setIndex : null);
    vibrate(15);
  }

  function writeWeightBackToProgram(exercise) {
    if (!activeWorkout || !activeWorkout.programId) return;
    const program = programs.find((entry) => entry.id === activeWorkout.programId);
    if (!program) return;
    let target = null;
    if (
      Number.isInteger(exercise.sourceIndex) &&
      program.items[exercise.sourceIndex] &&
      program.items[exercise.sourceIndex].n === exercise.n
    ) {
      target = program.items[exercise.sourceIndex];
    }
    if (!target) {
      target = program.items.find((item) => item.n === exercise.n) || null;
    }
    if (target && target.w !== exercise.w) {
      target.w = exercise.w;
      persistPrograms();
    }
  }

  function changeExercise(delta, allowFinish = false) {
    if (!activeWorkout) return;
    const targetIndex = activeWorkout.currentIndex + delta;
    if (targetIndex < 0) return;
    if (targetIndex >= activeWorkout.exercises.length) {
      if (allowFinish) finishWorkout();
      return;
    }
    const currentExercise = activeWorkout.exercises[activeWorkout.currentIndex];
    currentExercise.reps = normalizeReps(activeWorkout.reps);
    const targetExercise = activeWorkout.exercises[targetIndex];
    activeWorkout.currentIndex = targetIndex;
    activeWorkout.reps = normalizeReps(targetExercise.reps || 10);
    targetExercise.reps = activeWorkout.reps;
    activeWorkout.timer = null;
    persistActive();
    stopTimerInterval();
    clearDialTap();
    renderRoute();
    announce(
      `${targetExercise.n}, exercise ${targetIndex + 1} of ${activeWorkout.exercises.length}.`
    );
  }

  let modalEl = null;
  let modalKeydown = null;

  function closeModal() {
    if (modalKeydown) document.removeEventListener("keydown", modalKeydown);
    modalKeydown = null;
    if (modalEl) modalEl.remove();
    modalEl = null;
  }

  function showEndWorkoutConfirm(kind) {
    if (!activeWorkout) return;
    closeModal();
    const logged = countActiveLoggedSets();
    const titleId = makeId("modal-title");
    const isQuit = kind === "quit";
    const keepButton = el("button", {
      class: "btn btn-secondary",
      type: "button",
      text: isQuit ? "Cancel" : "Keep going"
    });
    const endButton = el("button", {
      class: "btn btn-primary",
      type: "button",
      text: isQuit ? "Save and quit" : "Finish workout"
    });
    const discardButton = isQuit
      ? el("button", {
          class: "btn btn-danger",
          type: "button",
          text: "Quit without saving"
        })
      : null;
    modalEl = el(
      "div",
      { class: "modal-backdrop" },
      el(
        "section",
        {
          class: "modal-card",
          role: "alertdialog",
          "aria-modal": "true",
          "aria-labelledby": titleId
        },
        el("h2", {
          class: "backup-section-title",
          id: titleId,
          text: isQuit ? "Do you want to quit?" : "Finish the workout?"
        }),
        el("p", {
          class: "backup-copy",
          text:
            logged > 0
              ? `${logged} logged ${pluralize(logged, "set")} ${
                  isQuit ? "can be saved to your calendar or discarded." : "will be saved to your calendar."
                }`
              : "No sets are logged, so nothing will be saved."
        }),
        el(
          "div",
          { class: `backup-apply${isQuit ? " is-stacked" : ""}` },
          endButton,
          discardButton,
          keepButton
        )
      )
    );
    keepButton.addEventListener("click", closeModal);
    endButton.addEventListener("click", () => {
      closeModal();
      finishWorkout();
    });
    if (discardButton) {
      discardButton.addEventListener("click", () => {
        closeModal();
        finishWorkout({ save: false });
      });
    }
    modalKeydown = (event) => {
      if (event.key === "Escape") closeModal();
    };
    document.addEventListener("keydown", modalKeydown);
    document.body.append(modalEl);
    keepButton.focus();
  }

  // Floating resume button, shown on every screen except the workout while a
  // workout is in progress. It keeps counting the rest timer.
  let resumeBubble = null;
  let bubbleInterval = null;

  const BUBBLE_SIZE = 64;
  const BUBBLE_MARGIN = 12;
  let bubblePos = null;
  let bubbleDragged = false;

  function loadBubblePos() {
    const saved = readJson(STORAGE_KEYS.bubble, null);
    bubblePos =
      saved && (saved.side === "left" || saved.side === "right") && Number.isFinite(saved.y)
        ? { side: saved.side, y: saved.y }
        : { side: "right", y: null };
  }

  function placeBubble() {
    if (!resumeBubble) return;
    if (!bubblePos) loadBubblePos();
    const width = window.innerWidth;
    const height = window.innerHeight;
    const x = bubblePos.side === "left" ? BUBBLE_MARGIN : width - BUBBLE_SIZE - BUBBLE_MARGIN;
    const fallback = height - BUBBLE_SIZE - BUBBLE_MARGIN - 8;
    const y = clamp(
      bubblePos.y === null ? fallback : bubblePos.y,
      BUBBLE_MARGIN,
      Math.max(BUBBLE_MARGIN, height - BUBBLE_SIZE - BUBBLE_MARGIN)
    );
    resumeBubble.style.left = `${x}px`;
    resumeBubble.style.top = `${y}px`;
  }

  // Flies in from the middle of the screen and rings twice to get noticed.
  function playBubbleEntrance() {
    if (!resumeBubble || typeof resumeBubble.animate !== "function") return;
    if (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const rect = resumeBubble.getBoundingClientRect();
    const dx = window.innerWidth / 2 - (rect.left + rect.width / 2);
    const dy = window.innerHeight * 0.45 - (rect.top + rect.height / 2);
    resumeBubble.animate(
      [
        { transform: `translate(${dx}px, ${dy}px) scale(2.4)`, opacity: 0 },
        { transform: `translate(${dx * 0.45}px, ${dy * 0.3}px) scale(1.7)`, opacity: 1, offset: 0.3 },
        { transform: "translate(0, 0) scale(1)", opacity: 1 }
      ],
      { duration: 850, easing: "cubic-bezier(0.2, 0.9, 0.25, 1.15)" }
    );
    const bubble = resumeBubble;
    bubble.classList.add("is-arriving");
    window.setTimeout(() => bubble.classList.remove("is-arriving"), 5600);
  }

  function bindBubbleDrag(button) {
    let drag = null;
    button.addEventListener("pointerdown", (event) => {
      if (event.pointerType === "mouse" && event.button !== 0) return;
      drag = {
        id: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        left: button.offsetLeft,
        top: button.offsetTop,
        moved: false
      };
      try {
        button.setPointerCapture(event.pointerId);
      } catch (error) {
        // Dragging still works without capture.
      }
    });
    button.addEventListener("pointermove", (event) => {
      if (!drag || event.pointerId !== drag.id) return;
      const dx = event.clientX - drag.x;
      const dy = event.clientY - drag.y;
      if (!drag.moved) {
        if (Math.hypot(dx, dy) < 8) return;
        drag.moved = true;
        try {
          button.setPointerCapture(event.pointerId);
        } catch (error) {
          // Dragging still works without capture.
        }
        button.classList.remove("is-snapping");
        button.classList.add("is-dragging");
      }
      button.style.left = `${clamp(drag.left + dx, 0, window.innerWidth - BUBBLE_SIZE)}px`;
      button.style.top = `${clamp(drag.top + dy, 0, window.innerHeight - BUBBLE_SIZE)}px`;
    });
    const end = (event) => {
      if (!drag || event.pointerId !== drag.id) return;
      const moved = drag.moved;
      drag = null;
      if (!moved) return;
      bubbleDragged = true;
      window.setTimeout(() => {
        bubbleDragged = false;
      }, 60);
      button.classList.remove("is-dragging");
      const center = button.offsetLeft + BUBBLE_SIZE / 2;
      bubblePos = {
        side: center < window.innerWidth / 2 ? "left" : "right",
        y: button.offsetTop
      };
      writeJson(STORAGE_KEYS.bubble, bubblePos);
      button.classList.add("is-snapping");
      placeBubble();
    };
    button.addEventListener("pointerup", end);
    button.addEventListener("pointercancel", end);
    button.addEventListener("click", (event) => {
      if (bubbleDragged) {
        event.preventDefault();
        return;
      }
      navigate("work");
    });
  }

  function updateResumeBubble() {
    if (!activeWorkout || currentView === "work") {
      if (bubbleInterval !== null) window.clearInterval(bubbleInterval);
      bubbleInterval = null;
      if (resumeBubble) resumeBubble.remove();
      resumeBubble = null;
      document.body.classList.remove("has-resume");
      return;
    }
    if (!resumeBubble) {
      resumeBubble = el("button", { class: "resume-bubble", type: "button" });
      bindBubbleDrag(resumeBubble);
      document.body.append(resumeBubble);
      placeBubble();
      playBubbleEntrance();
    }
    resumeBubble.dataset.key = "unset";
    document.body.classList.add("has-resume");
    paintResumeBubble();
    if (bubbleInterval === null) {
      bubbleInterval = window.setInterval(paintResumeBubble, 250);
    }
  }

  function paintResumeBubble() {
    if (!resumeBubble || !activeWorkout) return;
    const timer = activeWorkout.timer;
    const elapsed = getTimerElapsedMs(timer);
    const hasTimer = Boolean(timer) && elapsed > 0;
    const complete = hasTimer && elapsed >= getBreakMs();
    if (timer && timer.running && complete) {
      timer.elapsed = getBreakMs();
      timer.running = false;
      timer.startedAt = null;
      persistActive();
      vibrate([80, 60, 80]);
      announce("Rest complete.");
    }
    const text = hasTimer ? formatDurationMs(elapsed) : "";
    resumeBubble.classList.toggle("is-complete", complete);
    resumeBubble.classList.toggle("is-running", hasTimer && !complete && Boolean(timer.running));
    if (resumeBubble.dataset.key === text) return;
    resumeBubble.dataset.key = text;
    resumeBubble.setAttribute(
      "aria-label",
      hasTimer ? `Resume workout, rest ${text}` : "Resume workout"
    );
    if (hasTimer) resumeBubble.replaceChildren(document.createTextNode(text));
    else resumeBubble.replaceChildren(makeIcon("dumbbell"));
  }

  function finishWorkout({ save = true } = {}) {
    if (!activeWorkout) return;
    const hasLoggedSets =
      save && activeWorkout.exercises.some((exercise) => exercise.done.some(Boolean));
    if (hasLoggedSets) {
      const sessionExercises = activeWorkout.exercises.map((exercise) => ({
        n: exercise.n,
        sets: exercise.done
          .filter(Boolean)
          .map((set) => ({ r: set.r, w: set.w, t: set.t }))
      }));
      sessions.push({
        id: makeId("session"),
        date: activeWorkout.date,
        title: normalizedTitle(activeWorkout.title),
        exercises: sessionExercises
      });
      persistSessions();
    }
    activeWorkout = null;
    persistActive();
    stopTimerInterval();
    clearDialTap();
    releaseWakeLock();
    announce(
      hasLoggedSets
        ? "Workout finished and saved to your calendar."
        : save
          ? "Workout ended without any logged sets."
          : "Workout quit without saving."
    );
    if (routeFromLocation() === "log") renderRoute();
    else navigate("log");
  }

  function openActiveProgramEditor() {
    if (!activeWorkout) return;
    const program = programs.find(
      (entry) => entry.id === activeWorkout.programId
    );
    if (program) {
      editor = cloneProgramIntoEditor(program);
    } else {
      editor = {
        id: null,
        title: normalizedTitle(activeWorkout.title),
        items: activeWorkout.exercises.map((exercise) => ({
          key: makeId("row"),
          n: exercise.n,
          w: exercise.w,
          sets: exercise.sets
        })),
        originalSignature: null,
        backWasAvailable: programs.length > 0
      };
    }
    navigate("program");
  }

  function bindWorkoutSwipe(container) {
    container.addEventListener("pointerdown", (event) => {
      if (event.pointerType === "mouse" && event.button !== 0) {
        swipeState = null;
        return;
      }
      if (
        event.target.closest(
          "button, input, textarea, select, a, label, .stepper, .set-box"
        )
      ) {
        swipeState = null;
        return;
      }
      swipeState = {
        pointerId: event.pointerId,
        x: event.clientX,
        y: event.clientY
      };
    });

    container.addEventListener("pointerup", (event) => {
      if (!swipeState || swipeState.pointerId !== event.pointerId) {
        swipeState = null;
        return;
      }
      const deltaX = event.clientX - swipeState.x;
      const deltaY = event.clientY - swipeState.y;
      swipeState = null;
      if (
        Math.abs(deltaX) >= 50 &&
        Math.abs(deltaX) > Math.abs(deltaY) * 1.4
      ) {
        changeExercise(deltaX < 0 ? 1 : -1, false);
      }
    });

    container.addEventListener("pointercancel", () => {
      swipeState = null;
    });
  }

  /* -----------------------------------------------------------------------
     Rest timer
     ----------------------------------------------------------------------- */

  const DIAL_TAP_DELAY = 260;

  function getBreakMs() {
    const seconds = BREAKS.includes(Number(settings.break))
      ? Number(settings.break)
      : DEFAULT_BREAK;
    return seconds * 1000;
  }

  function getTimerElapsedMs(timer) {
    if (!timer) return 0;
    const accumulated = Number(timer.elapsed) || 0;
    let live = 0;
    if (timer.running) {
      const startedAt = Number(timer.startedAt);
      if (Number.isFinite(startedAt) && startedAt > 0) {
        live = Math.max(0, Date.now() - startedAt);
      }
    }
    return clamp(accumulated + live, 0, getBreakMs());
  }

  function paintTimer() {
    if (!workUi || !activeWorkout) return;
    const timer = activeWorkout.timer;
    const elapsed = getTimerElapsedMs(timer);
    const breakMs = getBreakMs();
    const complete = Boolean(timer && elapsed >= breakMs);
    const running = Boolean(timer && timer.running && !complete);

    workUi.timerEl.textContent = formatDurationMs(elapsed);
    workUi.timerEl.classList.toggle("is-complete", complete);
    workUi.dial.classList.toggle("is-running", running);
    workUi.dial.classList.toggle("is-complete", complete);
    const fraction = breakMs > 0 ? clamp(elapsed / breakMs, 0, 1) : 0;
    workUi.progressCircle.style.strokeDashoffset = String(1 - fraction);
    workUi.progressCircle.style.opacity = fraction > 0 ? "1" : "0";
  }

  function startTimerIntervalIfNeeded() {
    stopTimerInterval();
    if (
      currentView !== "work" ||
      !activeWorkout ||
      !workUi ||
      !activeWorkout.timer ||
      !activeWorkout.timer.running
    ) {
      return;
    }
    timerInterval = window.setInterval(tickRestTimer, 100);
    tickRestTimer();
  }

  function stopTimerInterval() {
    if (timerInterval !== null) {
      window.clearInterval(timerInterval);
      timerInterval = null;
    }
  }

  function tickRestTimer() {
    if (!activeWorkout || !workUi || !activeWorkout.timer) {
      stopTimerInterval();
      return;
    }
    const timer = activeWorkout.timer;
    const elapsed = getTimerElapsedMs(timer);
    if (elapsed >= getBreakMs()) {
      timer.elapsed = getBreakMs();
      timer.running = false;
      timer.startedAt = null;
      persistActive();
      stopTimerInterval();
      paintTimer();
      vibrate([80, 60, 80]);
      announce("Rest complete.");
      return;
    }
    paintTimer();
  }

  function startOrResumeRestTimer(restart = false) {
    if (!activeWorkout) return;
    let timer = activeWorkout.timer;
    if (
      !timer ||
      restart ||
      getTimerElapsedMs(timer) >= getBreakMs()
    ) {
      timer = {
        elapsed: 0,
        running: true,
        startedAt: Date.now()
      };
    } else {
      timer.elapsed = getTimerElapsedMs(timer);
      timer.running = true;
      timer.startedAt = Date.now();
    }
    activeWorkout.timer = timer;
    persistActive();
    paintTimer();
    startTimerIntervalIfNeeded();
    announce("Rest timer started.");
  }

  function pauseRestTimer() {
    if (!activeWorkout || !activeWorkout.timer) return;
    const timer = activeWorkout.timer;
    const elapsed = getTimerElapsedMs(timer);
    if (elapsed >= getBreakMs()) {
      timer.elapsed = getBreakMs();
      timer.running = false;
      timer.startedAt = null;
      persistActive();
      stopTimerInterval();
      paintTimer();
      return;
    }
    timer.elapsed = elapsed;
    timer.running = false;
    timer.startedAt = null;
    persistActive();
    stopTimerInterval();
    paintTimer();
    announce("Rest timer paused.");
  }

  function resetRestTimer(startAfterReset = false, shouldAnnounce = true) {
    if (!activeWorkout) return;
    stopTimerInterval();
    activeWorkout.timer = startAfterReset
      ? { elapsed: 0, running: true, startedAt: Date.now() }
      : null;
    persistActive();
    paintTimer();
    if (startAfterReset) {
      startTimerIntervalIfNeeded();
    }
    if (shouldAnnounce) {
      announce(
        startAfterReset
          ? "Rest timer restarted."
          : "Rest timer reset to zero."
      );
    }
  }

  function handleDialClick() {
    if (!activeWorkout || !workUi) return;
    if (dialTapTimer !== null) {
      window.clearTimeout(dialTapTimer);
      dialTapTimer = null;
      resetRestTimer(false);
      return;
    }
    dialTapTimer = window.setTimeout(() => {
      dialTapTimer = null;
      singleDialAction();
    }, DIAL_TAP_DELAY);
  }

  function singleDialAction() {
    if (!activeWorkout || !workUi) return;
    const timer = activeWorkout.timer;
    if (!timer) {
      startOrResumeRestTimer(false);
      return;
    }
    if (timer.running) {
      pauseRestTimer();
      return;
    }
    if (getTimerElapsedMs(timer) >= getBreakMs()) {
      resetRestTimer(true, false);
      return;
    }
    startOrResumeRestTimer(false);
  }

  function clearDialTap() {
    if (dialTapTimer !== null) {
      window.clearTimeout(dialTapTimer);
      dialTapTimer = null;
    }
  }

  function selectBreak(seconds) {
    if (!BREAKS.includes(seconds)) return;
    const changed = settings.break !== seconds;
    if (!changed) return;
    settings.break = seconds;
    persistSettings();
    clearDialTap();
    if (activeWorkout) {
      activeWorkout.break = seconds;
      activeWorkout.timer = null;
      persistActive();
    }
    stopTimerInterval();
    if (workUi) {
      workUi.breakButtons.forEach((button, index) => {
        const selected = BREAKS[index] === seconds;
        button.classList.toggle("is-selected", selected);
        button.setAttribute("aria-pressed", selected ? "true" : "false");
      });
      paintTimer();
    }
    announce(`Rest break set to ${seconds} seconds. Timer reset.`);
  }

  /* -----------------------------------------------------------------------
     Calendar
     ----------------------------------------------------------------------- */

  function activeCalendarSession() {
    if (!activeWorkout) return null;
    return {
      id: `active-${activeWorkout.id}`,
      date: activeWorkout.date,
      title: normalizedTitle(activeWorkout.title),
      exercises: activeWorkout.exercises.map((exercise) => ({
        n: exercise.n,
        sets: exercise.done
          .filter(Boolean)
          .map((set) => ({ r: set.r, w: set.w, t: set.t }))
      })),
      inProgress: true
    };
  }

  function eventsByDate() {
    const map = new Map();
    const add = (session) => {
      if (!map.has(session.date)) map.set(session.date, []);
      map.get(session.date).push(session);
    };
    const activeSession = activeCalendarSession();
    if (activeSession) add(activeSession);
    sessions.forEach(add);
    return map;
  }

  function initializeCalendar() {
    const events = eventsByDate();
    const trainedDates = Array.from(events.keys()).sort();
    const latest = trainedDates.length
      ? trainedDates[trainedDates.length - 1]
      : todayLocalDate();
    const date = dateFromString(latest) || new Date();
    calendar = {
      year: date.getFullYear(),
      month: date.getMonth(),
      selected: latest
    };
  }

  function trainedDatesInMonth(map, year, month) {
    const prefix = `${year}-${pad2(month + 1)}-`;
    return Array.from(map.keys())
      .filter((date) => date.startsWith(prefix))
      .sort();
  }

  function changeCalendarMonth(delta) {
    if (!calendar) initializeCalendar();
    const base = new Date(calendar.year, calendar.month + delta, 1, 12, 0, 0, 0);
    calendar.year = base.getFullYear();
    calendar.month = base.getMonth();
    const events = eventsByDate();
    const dates = trainedDatesInMonth(events, calendar.year, calendar.month);
    const selectedDate = dateFromString(calendar.selected);
    const selectedVisible =
      selectedDate &&
      selectedDate.getFullYear() === calendar.year &&
      selectedDate.getMonth() === calendar.month;
    if (!selectedVisible) {
      if (dates.length) {
        calendar.selected = dates[dates.length - 1];
      } else {
        const today = new Date();
        const isCurrentMonth =
          today.getFullYear() === calendar.year &&
          today.getMonth() === calendar.month;
        calendar.selected = isCurrentMonth
          ? todayLocalDate()
          : `${calendar.year}-${pad2(calendar.month + 1)}-01`;
      }
    }
    renderRoute();
  }

  function selectCalendarDay(dateString) {
    if (!calendar || !isValidDateString(dateString)) return;
    calendar.selected = dateString;
    renderRoute();
  }

  function firstTitleLetter(title) {
    const cleaned = String(title || "").trim();
    return cleaned ? cleaned.charAt(0).toUpperCase() : "•";
  }

  function totalLoggedSets(session) {
    return session.exercises.reduce(
      (total, exercise) => total + (exercise.sets ? exercise.sets.length : 0),
      0
    );
  }

  function createDayCell(
    dateString,
    dayNumber,
    isTrained,
    isToday,
    isSelected,
    marks
  ) {
    const labelParts = [formatFullDateForLabel(dateString)];
    if (isToday) labelParts.push("today");
    if (isTrained) {
      labelParts.push(
        `${marks.count} ${pluralize(marks.count, "session")} trained`
      );
    }
    if (isSelected) labelParts.push("selected");
    const day = el(
      "button",
      {
        class: [
          "day",
          isTrained ? "is-trained" : "",
          isToday ? "is-today" : "",
          isSelected ? "is-selected" : ""
        ]
          .filter(Boolean)
          .join(" "),
        type: "button",
        "aria-label": labelParts.join(", "),
        "aria-pressed": isSelected ? "true" : "false",
        "aria-current": isToday ? "date" : false
      },
      el("span", { class: "day-number", text: String(dayNumber) }),
      el("span", {
        class: "day-mark",
        text: isTrained ? `${marks.letter}${marks.count > 1 ? "+" : ""}` : "",
        "aria-hidden": "true"
      })
    );
    day.addEventListener("click", () => selectCalendarDay(dateString));
    return day;
  }

  function renderCalendarScreen() {
    if (!calendar) initializeCalendar();
    const screen = el("main", { class: "screen screen-calendar" });
    const top = el("header", { class: "page-top" }, makeBackButton("list"));
    screen.append(top);

    const card = el("section", {
      class: "calendar-card",
      "aria-labelledby": "calendar-month-heading"
    });

    const events = eventsByDate();
    const monthDates = trainedDatesInMonth(events, calendar.year, calendar.month);
    const calendarTop = el("div", { class: "calendar-top" });
    const previousMonthButton = el(
      "button",
      {
        class: "calendar-arrow",
        type: "button",
        "aria-label": "Previous month"
      },
      makeIcon("chevronLeft")
    );
    previousMonthButton.addEventListener("click", () => changeCalendarMonth(-1));
    const nextMonthButton = el(
      "button",
      {
        class: "calendar-arrow",
        type: "button",
        "aria-label": "Next month"
      },
      makeIcon("chevronRight")
    );
    nextMonthButton.addEventListener("click", () => changeCalendarMonth(1));
    const monthHeading = el("h1", {
      class: "month-title",
      id: "calendar-month-heading",
      text: formatMonthYear(calendar.year, calendar.month),
      "aria-live": "polite"
    });
    calendarTop.append(previousMonthButton, monthHeading, nextMonthButton);
    card.append(calendarTop);

    const trainedCount = monthDates.length;
    card.append(
      el("p", {
        class: "month-sub",
        text:
          trainedCount > 0
            ? `${trainedCount} trained ${pluralize(trainedCount, "day")}`
            : "No training"
      })
    );

    const weekdays = el("div", {
      class: "weekday-grid",
      "aria-hidden": "true"
    });
    WEEKDAYS_MONDAY_FIRST.forEach((name) => {
      weekdays.append(el("span", { class: "weekday", text: name }));
    });
    card.append(weekdays);

    const daysGrid = el("div", {
      class: "days-grid",
      role: "group",
      "aria-label": `${formatMonthYear(calendar.year, calendar.month)} days`
    });
    const offset = firstWeekdayOffset(calendar.year, calendar.month);
    const numberOfDays = daysInMonth(calendar.year, calendar.month);
    const totalCells = Math.ceil((offset + numberOfDays) / 7) * 7;
    const today = todayLocalDate();

    for (let cellIndex = 0; cellIndex < totalCells; cellIndex += 1) {
      const dayNumber = cellIndex - offset + 1;
      if (dayNumber < 1 || dayNumber > numberOfDays) {
        daysGrid.append(
          el("div", { class: "day is-blank", "aria-hidden": "true" })
        );
        continue;
      }
      const dateString = `${calendar.year}-${pad2(calendar.month + 1)}-${pad2(dayNumber)}`;
      const dayEvents = events.get(dateString) || [];
      const marks = {
        count: dayEvents.length,
        letter: dayEvents.length ? firstTitleLetter(dayEvents[0].title) : ""
      };
      daysGrid.append(
        createDayCell(
          dateString,
          dayNumber,
          dayEvents.length > 0,
          dateString === today,
          dateString === calendar.selected,
          marks
        )
      );
    }
    card.append(daysGrid);
    screen.append(card);

    const selectedEvents = events.get(calendar.selected) || [];
    if (selectedEvents.length === 0) {
      screen.append(
        el("p", {
          class: "empty-day",
          text: `Nothing logged on ${formatLongDay(calendar.selected)}.`
        })
      );
    } else {
      const list = el("div", {
        class: "session-list",
        "aria-label": `Sessions on ${formatFullDateForLabel(calendar.selected)}`
      });
      selectedEvents.forEach((session) => {
        const sessionCard = createSessionCard(session);
        list.append(createSwipeRow(session, sessionCard));
      });
      screen.append(list);
    }

    if (programs.length > 0) screen.append(createAddProgramCard(calendar.selected));
    screen.append(createNotesCard(calendar.selected));

    return screen;
  }

  /* -----------------------------------------------------------------------
     Inline exercise editing
     ----------------------------------------------------------------------- */

  function closeInlineExerciseEditor() {
    if (!inlineExerciseEditor) return;
    const { row, editor } = inlineExerciseEditor;
    inlineExerciseEditor = null;
    if (editor && editor.parentNode) editor.parentNode.removeChild(editor);
    if (row) {
      row.setAttribute("aria-expanded", "false");
      row.removeAttribute("aria-controls");
    }
  }

  function toggleInlineExerciseEditor(row, createEditor) {
    if (inlineExerciseEditor && inlineExerciseEditor.row === row) {
      closeInlineExerciseEditor();
      return;
    }
    closeInlineExerciseEditor();
    const editor = createEditor();
    if (!editor) return;
    const editorId = makeId("exercise-editor");
    editor.id = editorId;
    row.after(editor);
    row.setAttribute("aria-expanded", "true");
    row.setAttribute("aria-controls", editorId);
    inlineExerciseEditor = { row, editor };
    const nameInput = editor.querySelector(".exercise-edit-name");
    if (nameInput) nameInput.focus();
  }

  // Matches the grouping used by Progress: case and outer spaces are ignored.
  function exerciseKey(name) {
    return String(name ?? "").trim().toLowerCase();
  }

  function renameExerciseEverywhere(oldName, newName) {
    const oldKey = exerciseKey(oldName);
    const rename = (entry) => {
      if (exerciseKey(entry.n) === oldKey) entry.n = newName;
    };
    sessions.forEach((session) => session.exercises.forEach(rename));
    programs.forEach((program) => program.items.forEach(rename));
    if (activeWorkout) {
      activeWorkout.exercises.forEach(rename);
      persistActive();
    }
    persistSessions();
    persistPrograms();
  }

  function renameConflicts(oldName, newName) {
    const oldKey = exerciseKey(oldName);
    const newKey = exerciseKey(newName);
    if (oldKey === newKey) return false;
    const clashes = (entries) =>
      entries.some((entry) => exerciseKey(entry.n) === oldKey) &&
      entries.some((entry) => exerciseKey(entry.n) === newKey);
    return (
      sessions.some((session) => clashes(session.exercises)) ||
      programs.some((program) => clashes(program.items)) ||
      Boolean(activeWorkout && clashes(activeWorkout.exercises))
    );
  }

  function createInlineExerciseEditor(options) {
    const { label, name, sets, onSave } = options;
    const editor = el("div", {
      class: "exercise-editor",
      role: "group",
      "aria-label": label
    });
    const nameInput = el("input", {
      class: "exercise-edit-name",
      type: "text",
      value: name,
      "aria-label": "Exercise name",
      autocomplete: "off",
      spellcheck: "false",
      maxlength: "80"
    });
    editor.append(nameInput);

    const setInputs = [];
    let addSetButton = null;
    const addSetRow = (set) => {
      const index = setInputs.length;
      const weightInput = el("input", {
        class: "exercise-edit-weight",
        type: "number",
        inputmode: "decimal",
        min: "0",
        max: "1000",
        step: "0.01",
        placeholder: "—",
        "aria-label": `Set ${index + 1} weight in kilograms`
      });
      const repsInput = el("input", {
        class: "exercise-edit-reps",
        type: "number",
        inputmode: "numeric",
        min: "0",
        max: "999",
        step: "1",
        placeholder: "—",
        "aria-label": `Set ${index + 1} reps`
      });
      if (set) {
        const weight = Number(set.w);
        if (Number.isFinite(weight) && weight > 0) {
          weightInput.value = formatNumber(weight);
        }
        const reps = Number(set.r);
        if (Number.isFinite(reps) && reps > 0) {
          repsInput.value = String(Math.round(reps));
        }
      }
      setInputs.push({ weightInput, repsInput });
      const setRow = el("div", { class: "exercise-edit-set" });
      setRow.append(
        el("span", {
          class: "exercise-edit-set-label",
          text: `Set ${index + 1}`
        }),
        el(
          "label",
          { class: "exercise-edit-field" },
          weightInput,
          el("span", { class: "exercise-edit-unit", text: "kg" })
        ),
        el(
          "label",
          { class: "exercise-edit-field" },
          repsInput,
          el("span", { class: "exercise-edit-unit", text: "reps" })
        )
      );
      editor.insertBefore(setRow, addSetButton);
      if (addSetButton) addSetButton.disabled = setInputs.length >= MAX_ACTIVE_SETS;
    };
    if (Array.isArray(sets)) {
      addSetButton = el(
        "button",
        {
          class: "set-tool exercise-edit-addset",
          type: "button",
          "aria-label": "Add a set"
        },
        makeIcon("plus"),
        el("span", { text: "Add set" })
      );
      editor.append(addSetButton);
      (sets.length > 0 ? sets : [null]).forEach((set) => addSetRow(set));
      addSetButton.addEventListener("click", () => {
        const previous = setInputs[setInputs.length - 1];
        addSetRow(null);
        const added = setInputs[setInputs.length - 1];
        if (previous) added.weightInput.value = previous.weightInput.value;
        added.repsInput.focus();
        announce(`Set ${setInputs.length} added.`);
      });
    }

    const error = el("p", {
      class: "exercise-edit-error",
      role: "alert",
      hidden: true
    });
    editor.append(error);

    const actions = el("div", { class: "exercise-edit-actions" });
    const cancelButton = el("button", {
      class: "btn btn-secondary",
      type: "button",
      text: "Cancel"
    });
    const doneButton = el("button", {
      class: "btn btn-primary",
      type: "button",
      text: "Done"
    });
    actions.append(cancelButton, doneButton);
    editor.append(actions);

    const showError = (message) => {
      error.textContent = message;
      error.hidden = false;
      nameInput.focus();
    };

    const cancel = () => {
      const row = inlineExerciseEditor ? inlineExerciseEditor.row : null;
      closeInlineExerciseEditor();
      if (row) row.focus();
    };

    const save = () => {
      const newName = nameInput.value.trim();
      if (!newName) {
        showError("Name required");
        return;
      }
      const failure = onSave(
        newName,
        setInputs.map(({ weightInput, repsInput }) => ({
          w: normalizeWeight(weightInput.value),
          r: normalizeSessionReps(repsInput.value)
        }))
      );
      if (failure) {
        showError(failure);
        return;
      }
      closeInlineExerciseEditor();
      renderRoute();
    };

    doneButton.addEventListener("click", save);
    cancelButton.addEventListener("click", cancel);
    editor.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        cancel();
        return;
      }
      if (event.key !== "Enter") return;
      if (event.target instanceof HTMLButtonElement) return;
      event.preventDefault();
      save();
    });

    return editor;
  }

  function createSessionExerciseEditor(session, exercise, exerciseIndex) {
    const oldName = exercise.n;
    const existingSets = Array.isArray(exercise.sets) ? exercise.sets : [];
    return createInlineExerciseEditor({
      label: `Edit ${oldName}`,
      name: oldName,
      sets: existingSets,
      onSave: (newName, setValues) => {
        if (newName !== oldName) {
          const duplicate = session.exercises.some(
            (entry, index) =>
              index !== exerciseIndex &&
              exerciseKey(entry.n) === exerciseKey(newName)
          );
          if (duplicate || renameConflicts(oldName, newName)) {
            return "Name already used";
          }
        }
        if (existingSets.length === 0) {
          const firstSet = setValues[0];
          if (
            firstSet &&
            (firstSet.w > 0 || firstSet.r > 0 || setValues.length > 1)
          ) {
            exercise.sets = [
              { w: firstSet.w, r: firstSet.r, t: "00:00" }
            ];
          } else if (!Array.isArray(exercise.sets)) {
            exercise.sets = [];
          }
        } else {
          existingSets.forEach((set, index) => {
            const values = setValues[index];
            if (!values) return;
            set.w = values.w;
            set.r = values.r;
          });
        }
        const baseCount = Math.max(existingSets.length, 1);
        if (setValues.length > baseCount) {
          if (!Array.isArray(exercise.sets)) exercise.sets = [];
          setValues.slice(baseCount).forEach((values) => {
            exercise.sets.push({ w: values.w, r: values.r, t: "00:00" });
          });
        }
        if (newName !== oldName) {
          renameExerciseEverywhere(oldName, newName);
        } else {
          persistSessions();
        }
        pendingExpandedSessionId = session.id;
        return null;
      }
    });
  }

  function createProgressExerciseEditor(entry) {
    return createInlineExerciseEditor({
      label: `Rename ${entry.name}`,
      name: entry.name,
      sets: null,
      onSave: (newName) => {
        if (newName === entry.name) return null;
        if (renameConflicts(entry.name, newName)) {
          return "Name already used";
        }
        renameExerciseEverywhere(entry.name, newName);
        return null;
      }
    });
  }

  function createSessionCard(session) {
    const setCount = totalLoggedSets(session);
    const card = el("article", { class: "session-card" });
    const bodyId = makeId("session-body");
    const header = el("button", {
      class: "session-head",
      type: "button",
      "aria-expanded": "false",
      "aria-controls": bodyId
    });
    const copy = el("span", { class: "session-head-copy" });
    copy.append(el("span", { class: "session-title", text: session.title }));

    const meta = el("span", { class: "session-meta" });
    if (session.inProgress) {
      meta.append(
        el("span", {
          class: "session-status",
          text:
            session.date === todayLocalDate()
              ? "Today, in progress"
              : `${formatSessionDate(session.date)}, in progress`
        })
      );
    } else {
      meta.append(
        el("span", { text: formatSessionDate(session.date) })
      );
    }
    meta.append(el("span", { class: "session-meta-dot", text: "·" }));
    meta.append(
      el("span", {
        text: `${setCount} ${pluralize(setCount, "set")}`
      })
    );
    copy.append(meta);
    header.append(
      copy,
      el(
        "span",
        { class: "session-chevron", "aria-hidden": "true" },
        makeIcon("chevronDown")
      )
    );

    const body = el("div", { class: "session-body", id: bodyId, hidden: true });
    const exerciseEntries = (
      Array.isArray(session.exercises) ? session.exercises : []
    ).map((exercise, index) => ({ exercise, index }));
    const visibleExercises = session.inProgress
      ? exerciseEntries.filter(
          ({ exercise }) => exercise.sets && exercise.sets.length > 0
        )
      : exerciseEntries;
    if (visibleExercises.length === 0) {
      body.append(
        el("p", {
          class: "session-exercises-empty",
          text: "No sets checked yet."
        })
      );
    } else {
      visibleExercises.forEach(({ exercise, index: exerciseIndex }) => {
        const sets = Array.isArray(exercise.sets) ? exercise.sets : [];
        const weights = sets.map((set) => Number(set.w) || 0);
        const bestWeight = weights.length ? Math.max(...weights) : 0;
        const reps = sets.map((set) => Number(set.r));
        const editable = !session.inProgress;
        const row = el(
          editable ? "button" : "div",
          {
            class: `session-exercise${editable ? " is-editable" : ""}`,
            type: editable ? "button" : undefined,
            "aria-expanded": editable ? "false" : undefined
          },
          el("span", { class: "session-ex-name", text: exercise.n }),
          el(
            "span",
            { class: "session-ex-data" },
            el("span", {
              class: "session-ex-weight",
              text:
                bestWeight > 0
                  ? `${formatNumber(bestWeight)} kg`
                  : "Body weight"
            }),
            el("span", {
              class: "session-ex-reps",
              text: formatRepsList(reps)
            })
          )
        );
        if (editable) {
          row.append(
            el(
              "span",
              { class: "session-ex-edit", "aria-hidden": "true" },
              makeIcon("pencil")
            )
          );
          row.addEventListener("click", () => {
            toggleInlineExerciseEditor(row, () =>
              createSessionExerciseEditor(session, exercise, exerciseIndex)
            );
          });
        }
        body.append(row);
      });
    }

    if (!session.inProgress && pendingExpandedSessionId === session.id) {
      pendingExpandedSessionId = null;
      header.setAttribute("aria-expanded", "true");
      body.hidden = false;
    }

    header.addEventListener("click", () => {
      const expanded = header.getAttribute("aria-expanded") === "true";
      header.setAttribute("aria-expanded", expanded ? "false" : "true");
      body.hidden = expanded;
      if (expanded) closeInlineExerciseEditor();
    });

    card.append(header, body);
    return card;
  }

  // Adds a saved program as a session on any day. Weights can be changed
  // before adding; reps stay empty and can be filled in from the session card.
  function createAddProgramCard(dateString) {
    const wrap = el("section", { class: "add-day" });
    const panelId = makeId("add-day");
    const toggle = el(
      "button",
      {
        class: "add-exercise",
        type: "button",
        "aria-expanded": "false",
        "aria-controls": panelId
      },
      makeIcon("plus"),
      el("span", { text: "Add a program" })
    );
    const panel = el("div", { class: "backup-card add-day-panel", id: panelId, hidden: true });
    wrap.append(toggle, panel);

    const close = () => {
      panel.hidden = true;
      panel.replaceChildren();
      toggle.setAttribute("aria-expanded", "false");
    };

    const showProgram = (program, choices) => {
      choices.querySelectorAll(".merge-choice").forEach((button) => {
        const selected = button.dataset.id === program.id;
        button.classList.toggle("is-selected", selected);
        button.setAttribute("aria-pressed", selected ? "true" : "false");
      });
      const old = panel.querySelector(".add-day-form");
      if (old) old.remove();
      const form = el("div", { class: "add-day-form" });
      const inputs = program.items.map((item, index) => {
        const input = el("input", {
          class: "exercise-edit-weight",
          type: "number",
          inputmode: "decimal",
          min: "0",
          max: "1000",
          step: "0.5",
          placeholder: "—",
          "aria-label": `${item.n || "Exercise"} weight in kilograms`
        });
        if (item.w > 0) input.value = formatNumber(item.w);
        form.append(
          el(
            "div",
            { class: "add-day-row" },
            el("span", { class: "add-day-name", text: item.n || "Exercise" }),
            el("label", { class: "exercise-edit-field" }, input, el("span", { class: "exercise-edit-unit", text: "kg" }))
          )
        );
        return { item, input, index };
      });
      const cancel = el("button", { class: "btn btn-secondary", type: "button", text: "Cancel" });
      const add = el("button", {
        class: "btn btn-primary",
        type: "button",
        text: `Add to ${formatLongDay(dateString)}`
      });
      cancel.addEventListener("click", close);
      add.addEventListener("click", () => {
        const session = {
          id: makeId("session"),
          date: dateString,
          title: normalizedTitle(program.title),
          exercises: inputs.map(({ item, input }) => {
            const weight = normalizeWeight(input.value === "" ? 0 : Number(input.value));
            return {
              n: String(item.n || "").trim() || "Exercise",
              sets: Array.from({ length: clampInt(item.sets, 1, 6) }, () => ({
                r: 0,
                w: weight,
                t: "00:00"
              }))
            };
          })
        };
        sessions.push(session);
        sessions.sort((a, b) => a.date.localeCompare(b.date));
        persistSessions();
        pendingExpandedSessionId = session.id;
        renderRoute();
        announce(`${session.title} added to ${formatLongDay(dateString)}.`);
      });
      form.append(el("div", { class: "backup-apply" }, cancel, add));
      panel.append(form);
    };

    toggle.addEventListener("click", () => {
      if (!panel.hidden) {
        close();
        return;
      }
      panel.hidden = false;
      toggle.setAttribute("aria-expanded", "true");
      panel.append(
        el("h2", { class: "backup-section-title", text: `Add to ${formatLongDay(dateString)}` })
      );
      const choices = el("div", { class: "merge-choices", role: "group", "aria-label": "Program" });
      programs.forEach((program) => {
        const button = el("button", {
          class: "merge-choice",
          type: "button",
          text: program.title,
          "aria-pressed": "false",
          dataset: { id: program.id }
        });
        button.addEventListener("click", () => showProgram(program, choices));
        choices.append(button);
      });
      panel.append(choices);
    });
    return wrap;
  }

  function openModal(card) {
    closeModal();
    modalEl = el("div", { class: "modal-backdrop" }, card);
    modalEl.addEventListener("pointerdown", (event) => {
      if (event.target === modalEl) closeModal();
    });
    modalKeydown = (event) => {
      if (event.key === "Escape") closeModal();
    };
    document.addEventListener("keydown", modalKeydown);
    document.body.append(modalEl);
  }

  function showDeleteSessionConfirm(session, onCancel) {
    const titleId = makeId("modal-title");
    const sets = totalLoggedSets(session);
    const keepButton = el("button", { class: "btn btn-secondary", type: "button", text: "Keep" });
    const deleteButton = el("button", { class: "btn btn-danger", type: "button", text: "Delete" });
    openModal(
      el(
        "section",
        { class: "modal-card", role: "alertdialog", "aria-modal": "true", "aria-labelledby": titleId },
        el("h2", { class: "backup-section-title", id: titleId, text: "Delete this workout?" }),
        el("p", {
          class: "backup-copy",
          text: `${session.title}, ${formatSessionDate(session.date)}, ${sets} ${pluralize(sets, "set")}. ${session.inProgress ? "The workout in progress will be dropped. " : ""}This cannot be undone.`
        }),
        el("div", { class: "backup-apply" }, keepButton, deleteButton)
      )
    );
    keepButton.addEventListener("click", () => {
      closeModal();
      if (onCancel) onCancel();
    });
    deleteButton.addEventListener("click", () => {
      closeModal();
      if (session.inProgress) {
        finishWorkout({ save: false });
        announce("Workout deleted.");
        return;
      }
      sessions = sessions.filter((entry) => entry !== session);
      persistSessions();
      renderRoute();
      announce("Workout deleted.");
    });
    keepButton.focus();
  }

  function showEditSessionModal(session, onCancel) {
    const titleId = makeId("modal-title");
    const titleInput = el("input", {
      class: "exercise-edit-name",
      type: "text",
      value: session.title,
      maxlength: "80",
      "aria-label": "Workout name",
      autocomplete: "off",
      spellcheck: "false"
    });
    const dateInput = el("input", {
      class: "exercise-edit-name",
      type: "date",
      value: session.date,
      "aria-label": "Workout date"
    });
    const cancelButton = el("button", { class: "btn btn-secondary", type: "button", text: "Cancel" });
    const saveButton = el("button", { class: "btn btn-primary", type: "button", text: "Save" });
    openModal(
      el(
        "section",
        { class: "modal-card", role: "dialog", "aria-modal": "true", "aria-labelledby": titleId },
        el("h2", { class: "backup-section-title", id: titleId, text: "Edit workout" }),
        el("div", { class: "modal-fields" }, titleInput, dateInput),
        el("div", { class: "backup-apply" }, cancelButton, saveButton)
      )
    );
    const save = () => {
      const title = titleInput.value.trim();
      if (title) session.title = title.slice(0, 80);
      if (isValidDateString(dateInput.value)) {
        session.date = dateInput.value;
        const moved = dateFromString(session.date);
        calendar = { year: moved.getFullYear(), month: moved.getMonth(), selected: session.date };
      }
      sessions.sort((a, b) => a.date.localeCompare(b.date));
      persistSessions();
      pendingExpandedSessionId = session.id;
      closeModal();
      renderRoute();
      announce("Workout updated.");
    };
    cancelButton.addEventListener("click", () => {
      closeModal();
      if (onCancel) onCancel();
    });
    saveButton.addEventListener("click", save);
    titleInput.addEventListener("keydown", (event) => {
      if (event.key === "Enter") save();
    });
    titleInput.focus();
  }

  // Swipe a saved workout: left reveals Delete, right reveals Edit. A long
  // swipe runs the action. Arrow keys on the header do the same.
  const SWIPE_ACTION_WIDTH = 96;
  let closeOpenSwipe = null;

  function createSwipeRow(session, card) {
    const row = el("div", { class: "swipe-row" });
    const editButton = el(
      "button",
      { class: "swipe-action swipe-edit", type: "button", tabindex: "-1", "aria-label": `Edit ${session.title}` },
      makeIcon("pencil"),
      el("span", { text: "Edit" })
    );
    const deleteButton = el(
      "button",
      { class: "swipe-action swipe-delete", type: "button", tabindex: "-1", "aria-label": `Delete ${session.title}` },
      makeIcon("trash"),
      el("span", { text: "Delete" })
    );
    card.classList.add("swipe-card");
    const canEdit = !session.inProgress;
    if (canEdit) row.append(editButton);
    row.append(deleteButton, card);

    let openX = 0;
    let gesture = null;
    let suppressClick = false;
    let outside = null;

    const settle = (x, animate = true) => {
      openX = x;
      card.style.transition = animate ? "transform 220ms var(--ease)" : "none";
      card.style.transform = x ? `translateX(${x}px)` : "";
      row.classList.toggle("is-active", x !== 0);
      editButton.tabIndex = x > 0 ? 0 : -1;
      deleteButton.tabIndex = x < 0 ? 0 : -1;
      if (outside) {
        document.removeEventListener("pointerdown", outside, true);
        outside = null;
      }
      if (x !== 0) {
        if (closeOpenSwipe && closeOpenSwipe !== close) closeOpenSwipe();
        closeOpenSwipe = close;
        outside = (event) => {
          if (!row.contains(event.target)) close();
        };
        document.addEventListener("pointerdown", outside, true);
      } else if (closeOpenSwipe === close) {
        closeOpenSwipe = null;
      }
    };
    const close = () => settle(0);

    card.addEventListener("pointerdown", (event) => {
      if (event.pointerType === "mouse" && event.button !== 0) return;
      if (event.target.closest("input, textarea, select, .exercise-editor")) return;
      gesture = { id: event.pointerId, x: event.clientX, y: event.clientY, base: openX, dragging: false };
    });
    card.addEventListener("pointermove", (event) => {
      if (!gesture || event.pointerId !== gesture.id) return;
      const dx = event.clientX - gesture.x;
      const dy = event.clientY - gesture.y;
      if (!gesture.dragging) {
        if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) {
          gesture = null;
          return;
        }
        if (Math.abs(dx) < 8 || Math.abs(dx) < Math.abs(dy) * 1.4) return;
        gesture.dragging = true;
        row.classList.add("is-active");
        try {
          card.setPointerCapture(event.pointerId);
        } catch (error) {
          // Dragging still works without capture.
        }
      }
      const width = row.clientWidth;
      const x = clamp(gesture.base + dx, -width, canEdit ? width : 0);
      card.style.transition = "none";
      card.style.transform = `translateX(${x}px)`;
      gesture.x2 = x;
    });
    const finish = (event) => {
      if (!gesture || event.pointerId !== gesture.id) return;
      const done = gesture;
      gesture = null;
      if (!done.dragging) return;
      suppressClick = true;
      window.setTimeout(() => {
        suppressClick = false;
      }, 60);
      const x = done.x2 === undefined ? done.base : done.x2;
      const width = row.clientWidth;
      if (event.type === "pointercancel") return settle(done.base);
      if (x <= -width * 0.6) {
        settle(0);
        showDeleteSessionConfirm(session, close);
      } else if (x >= width * 0.6) {
        settle(0);
        showEditSessionModal(session, close);
      } else if (x <= -SWIPE_ACTION_WIDTH / 2) {
        settle(-SWIPE_ACTION_WIDTH);
      } else if (x >= SWIPE_ACTION_WIDTH / 2) {
        settle(SWIPE_ACTION_WIDTH);
      } else {
        settle(0);
      }
    };
    card.addEventListener("pointerup", finish);
    card.addEventListener("pointercancel", finish);
    card.addEventListener(
      "click",
      (event) => {
        if (suppressClick || openX !== 0) {
          event.preventDefault();
          event.stopPropagation();
          if (openX !== 0 && !suppressClick) close();
        }
      },
      true
    );
    card.addEventListener("keydown", (event) => {
      if (event.target.closest("input, textarea, select")) return;
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        settle(-SWIPE_ACTION_WIDTH);
        deleteButton.focus();
      } else if (event.key === "ArrowRight" && canEdit) {
        event.preventDefault();
        settle(SWIPE_ACTION_WIDTH);
        editButton.focus();
      } else if (event.key === "Escape" && openX !== 0) {
        close();
      }
    });
    deleteButton.addEventListener("click", () => showDeleteSessionConfirm(session, close));
    editButton.addEventListener("click", () => showEditSessionModal(session, close));
    return row;
  }

  function autoGrowNote(textarea) {
    textarea.style.height = "auto";
    textarea.style.height = `${textarea.scrollHeight}px`;
  }

  function createNotesCard(dateString) {
    const storedText = readNotes()[dateString] || "";
    const bodyId = makeId("note-body");
    const card = el("article", {
      class: "note-card",
      dataset: { date: dateString }
    });

    const header = el("button", {
      class: "note-head",
      type: "button",
      "aria-expanded": "false",
      "aria-controls": bodyId
    });
    const copy = el("span", { class: "note-head-copy" });
    copy.append(el("span", { class: "note-title", text: "Notes" }));
    copy.append(
      el("span", { class: "note-date", text: formatLongDay(dateString) })
    );

    const written = el("span", {
      class: "note-written",
      text: "Written",
      hidden: !storedText
    });
    const tail = el(
      "span",
      { class: "note-tail" },
      written,
      el(
        "span",
        { class: "note-chevron", "aria-hidden": "true" },
        makeIcon("chevronDown")
      )
    );
    header.append(copy, tail);

    const body = el("div", { class: "note-body", id: bodyId, hidden: true });
    const textarea = el("textarea", {
      class: "note-input",
      rows: "3",
      maxlength: String(NOTE_MAX_LENGTH),
      placeholder: "How did you feel about your training today? Was it great?",
      "aria-label": `Note for ${formatFullDateForLabel(dateString)}`,
      spellcheck: "true"
    });
    textarea.value = storedText;
    body.append(textarea);
    card.append(header, body);

    textarea.addEventListener("input", () => {
      saveNote(dateString, textarea.value);
      written.hidden = textarea.value.trim() === "";
      autoGrowNote(textarea);
    });

    header.addEventListener("click", () => {
      const expanded = header.getAttribute("aria-expanded") === "true";
      header.setAttribute("aria-expanded", expanded ? "false" : "true");
      body.hidden = expanded;
      if (!expanded) {
        autoGrowNote(textarea);
        textarea.focus();
      }
    });

    return card;
  }

  /* -----------------------------------------------------------------------
     Progress
     ----------------------------------------------------------------------- */

  function buildProgressEntries() {
    const orderedSessions = sessions
      .map((session, index) => ({ session, index }))
      .sort(
        (a, b) =>
          a.session.date.localeCompare(b.session.date) || a.index - b.index
      );
    const entries = new Map();
    const firstSeen = [];

    orderedSessions.forEach(({ session }) => {
      const perExercise = new Map();
      session.exercises.forEach((exercise) => {
        if (!exercise.sets || exercise.sets.length === 0) return;
        const key = String(exercise.n || "").trim().toLowerCase();
        if (!key) return;
        if (!perExercise.has(key)) {
          perExercise.set(key, {
            name: String(exercise.n).trim(),
            sets: []
          });
        }
        perExercise.get(key).sets.push(...exercise.sets);
      });

      perExercise.forEach((data, key) => {
        if (!entries.has(key)) {
          entries.set(key, {
            key,
            name: data.name,
            sessionSets: []
          });
          firstSeen.push(key);
        }
        entries.get(key).sessionSets.push(data.sets);
      });
    });

    return firstSeen
      .map((key) => entries.get(key))
      .filter((entry) => entry && entry.sessionSets.length >= 2)
      .map((entry) => {
        const allSets = entry.sessionSets.flat();
        const weighted = allSets.some((set) => Number(set.w) > 0);
        const values = entry.sessionSets.map((sets) => {
          if (weighted) {
            return Math.max(...sets.map((set) => Number(set.w) || 0));
          }
          return sets.reduce((sum, set) => sum + (Number(set.r) || 0), 0);
        });
        const first = values[0];
        const latest = values[values.length - 1];
        const delta = Math.round((latest - first) * 100) / 100;
        return {
          name: entry.name,
          values,
          first,
          latest,
          delta,
          unit: weighted ? "kg" : "reps"
        };
      });
  }

  function createSparkline(values) {
    const width = 84;
    const height = 32;
    const padding = 5;
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("class", "sparkline");
    svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("focusable", "false");
    const min = Math.min(...values);
    const max = Math.max(...values);
    const range = max - min;
    const points = values.map((value, index) => {
      const x =
        values.length === 1
          ? width / 2
          : padding + (index / (values.length - 1)) * (width - padding * 2);
      const normalized = range === 0 ? 0.5 : (value - min) / range;
      const y = padding + (1 - normalized) * (height - padding * 2);
      return { x, y };
    });

    const polyline = document.createElementNS(SVG_NS, "polyline");
    polyline.setAttribute("points", points.map((point) => `${point.x},${point.y}`).join(" "));
    polyline.setAttribute("fill", "none");
    polyline.setAttribute("stroke", "currentColor");
    polyline.setAttribute("stroke-width", "2.5");
    polyline.setAttribute("stroke-linecap", "round");
    polyline.setAttribute("stroke-linejoin", "round");
    svg.append(polyline);

    const last = points[points.length - 1];
    const dot = document.createElementNS(SVG_NS, "circle");
    dot.setAttribute("cx", String(last.x));
    dot.setAttribute("cy", String(last.y));
    dot.setAttribute("r", "3.2");
    dot.setAttribute("fill", "currentColor");
    svg.append(dot);
    return svg;
  }

  function formatDelta(delta) {
    const rounded = Math.round(delta * 100) / 100;
    if (rounded > 0) return `+${formatNumber(rounded)}`;
    if (rounded < 0) return `-${formatNumber(Math.abs(rounded))}`;
    return "0";
  }

  function renderProgressScreen() {
    const screen = el("main", { class: "screen screen-progress" });
    screen.append(el("header", { class: "page-top" }, makeBackButton("list")));
    const entries = buildProgressEntries();
    const card = el("section", {
      class: "progress-card",
      "aria-labelledby": "progress-title"
    });
    card.append(
      el("h1", {
        class: "progress-title",
        id: "progress-title",
        text: "Progress"
      })
    );

    if (entries.length === 0) {
      card.append(
        el("p", {
          class: "progress-hint",
          text: "Log at least two sessions to see progress."
        })
      );
    } else {
      const list = el("div", { class: "progress-list" });
      entries.forEach((entry) => {
        const metrics = el("span", { class: "progress-metrics" });
        const latest = el("span", { class: "progress-latest" });
        latest.append(document.createTextNode(formatNumber(entry.latest)));
        latest.append(
          el("span", { class: "progress-latest-unit", text: entry.unit })
        );
        const delta = el("span", {
          class: `progress-delta${entry.delta > 0 ? " is-positive" : ""}`,
          text: formatDelta(entry.delta)
        });
        metrics.append(latest, delta);
        const row = el(
          "button",
          {
            class: "progress-row is-editable",
            type: "button",
            "aria-expanded": "false"
          },
          el("span", { class: "progress-name", text: entry.name }),
          createSparkline(entry.values),
          metrics,
          el(
            "span",
            { class: "progress-edit", "aria-hidden": "true" },
            makeIcon("pencil")
          )
        );
        row.addEventListener("click", () => {
          toggleInlineExerciseEditor(row, () =>
            createProgressExerciseEditor(entry)
          );
        });
        list.append(row);
      });
      card.append(list);
    }

    screen.append(card);
    return screen;
  }

  /* -----------------------------------------------------------------------
     Backup and merge
     ----------------------------------------------------------------------- */

  const BACKUP_LIMITS = Object.freeze({
    sessions: 5000,
    exercises: 200,
    sets: 100,
    programs: 200,
    programItems: 200,
    notes: 5000,
    noteLength: NOTE_MAX_LENGTH,
    nameLength: 80,
    titleLength: 80,
    idLength: 120
  });

  function cloneJson(value) {
    return JSON.parse(JSON.stringify(value));
  }

  function clampBackupText(value, maxLength) {
    return String(value === null || value === undefined ? "" : value).slice(
      0,
      maxLength
    );
  }

  function readBackupSnapshot() {
    const value = readJson(STORAGE_KEYS.backupBeforeMerge, null);
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    if (!Array.isArray(value.sessions) || !Array.isArray(value.programs)) {
      return null;
    }
    if (!value.notes || typeof value.notes !== "object" || Array.isArray(value.notes)) {
      return null;
    }
    return value;
  }

  // Restores the pre-merge data while keeping sessions logged and notes
  // written after the merge. Older snapshots have no record of the merge.
  function buildUndoState(snapshot) {
    const restoredSessions = cloneJson(snapshot.sessions);
    const restoredNotes = cloneJson(snapshot.notes);
    const merged = snapshot.merged;
    let keptSessions = 0;
    let keptNotes = 0;
    if (merged && Array.isArray(merged.sessionIds) && merged.notes) {
      const known = new Set(
        merged.sessionIds.concat(restoredSessions.map((session) => session.id))
      );
      sessions.forEach((session) => {
        if (known.has(session.id)) return;
        restoredSessions.push(cloneJson(session));
        keptSessions += 1;
      });
      restoredSessions.sort((a, b) => a.date.localeCompare(b.date));
      const current = readNotes();
      const dates = new Set([...Object.keys(current), ...Object.keys(merged.notes)]);
      dates.forEach((date) => {
        if (current[date] === merged.notes[date]) return;
        if (current[date] === undefined) delete restoredNotes[date];
        else restoredNotes[date] = current[date];
        keptNotes += 1;
      });
    }
    return {
      sessions: restoredSessions,
      programs: cloneJson(snapshot.programs),
      notes: restoredNotes,
      tracked: Boolean(merged),
      keptSessions,
      keptNotes
    };
  }

  function describeUndo(state) {
    if (!state.tracked) {
      return "Restore the sessions, programs and notes from before the last merge? Everything logged or edited since then will be lost. This clears the undo snapshot.";
    }
    return `Restore the data from before the last merge? Kept: ${state.keptSessions} ${pluralize(state.keptSessions, "session")} logged and ${state.keptNotes} ${pluralize(state.keptNotes, "note")} changed since then. Other edits to sessions and programs made since the merge will be lost. This clears the undo snapshot.`;
  }

  function normalizeBackupUpload(parsed) {
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { error: "This file is not a Workout Tracker backup." };
    }
    if (parsed.format !== BACKUP_FORMAT) {
      return { error: "This file is not a Workout Tracker backup." };
    }
    if (parsed.version !== BACKUP_VERSION) {
      return { error: "This backup version is not supported." };
    }
    const data = parsed.data;
    const migrations = parsed.migrations;
    if (!data || typeof data !== "object" || Array.isArray(data)) {
      return { error: "The backup data is missing or invalid." };
    }
    if (
      !migrations ||
      typeof migrations !== "object" ||
      Array.isArray(migrations) ||
      typeof migrations.importV1 !== "boolean" ||
      typeof migrations.barFixV1 !== "boolean"
    ) {
      return { error: "The backup migration information is missing or invalid." };
    }
    if (!Array.isArray(data.sessions) || data.sessions.length > BACKUP_LIMITS.sessions) {
      return { error: "The backup sessions are missing or too large." };
    }
    if (!Array.isArray(data.programs) || data.programs.length > BACKUP_LIMITS.programs) {
      return { error: "The backup programs are missing or too large." };
    }
    if (!data.notes || typeof data.notes !== "object" || Array.isArray(data.notes)) {
      return { error: "The backup notes are missing or invalid." };
    }
    const noteDates = Object.keys(data.notes);
    if (noteDates.length > BACKUP_LIMITS.notes) {
      return { error: "The backup contains too many notes." };
    }

    const sessions = [];
    for (const entry of data.sessions) {
      if (
        !entry ||
        typeof entry !== "object" ||
        Array.isArray(entry) ||
        !isValidDateString(entry.date) ||
        typeof entry.id !== "string" ||
        typeof entry.title !== "string" ||
        !Array.isArray(entry.exercises) ||
        entry.exercises.length > BACKUP_LIMITS.exercises
      ) {
        return { error: "The backup contains invalid session data." };
      }
      const exercises = [];
      for (const exercise of entry.exercises) {
        if (
          !exercise ||
          typeof exercise !== "object" ||
          Array.isArray(exercise) ||
          typeof exercise.n !== "string" ||
          !Array.isArray(exercise.sets) ||
          exercise.sets.length > BACKUP_LIMITS.sets
        ) {
          return { error: "The backup contains invalid exercise data." };
        }
        const sets = [];
        for (const set of exercise.sets) {
          if (
            !set ||
            typeof set !== "object" ||
            Array.isArray(set) ||
            typeof set.w !== "number" ||
            !Number.isFinite(set.w) ||
            typeof set.r !== "number" ||
            !Number.isFinite(set.r) ||
            typeof set.t !== "string" ||
            !/^\d{2}:\d{2}$/.test(set.t)
          ) {
            return { error: "The backup contains invalid set data." };
          }
          sets.push({
            w: normalizeWeight(set.w),
            r: normalizeSessionReps(set.r),
            t: set.t
          });
        }
        exercises.push({
          n: clampBackupText(exercise.n, BACKUP_LIMITS.nameLength),
          sets
        });
      }
      sessions.push({
        id: clampBackupText(entry.id, BACKUP_LIMITS.idLength) || makeId("session"),
        date: entry.date,
        title: clampBackupText(entry.title, BACKUP_LIMITS.titleLength) || "Workout",
        exercises
      });
    }

    const programs = [];
    for (const entry of data.programs) {
      if (
        !entry ||
        typeof entry !== "object" ||
        Array.isArray(entry) ||
        typeof entry.id !== "string" ||
        typeof entry.title !== "string" ||
        !Array.isArray(entry.items) ||
        entry.items.length > BACKUP_LIMITS.programItems
      ) {
        return { error: "The backup contains invalid program data." };
      }
      const items = [];
      for (const item of entry.items) {
        if (
          !item ||
          typeof item !== "object" ||
          Array.isArray(item) ||
          typeof item.n !== "string" ||
          typeof item.w !== "number" ||
          !Number.isFinite(item.w) ||
          typeof item.sets !== "number" ||
          !Number.isFinite(item.sets)
        ) {
          return { error: "The backup contains invalid program exercise data." };
        }
        items.push({
          n: clampBackupText(item.n, BACKUP_LIMITS.nameLength),
          w: normalizeWeight(item.w),
          sets: clampInt(item.sets, 1, 6)
        });
      }
      programs.push({
        id: clampBackupText(entry.id, BACKUP_LIMITS.idLength) || makeId("program"),
        title: clampBackupText(entry.title, BACKUP_LIMITS.titleLength) || "My program",
        items
      });
    }

    const notes = {};
    for (const date of noteDates) {
      if (!isValidDateString(date) || typeof data.notes[date] !== "string") {
        return { error: "The backup contains invalid notes." };
      }
      const text = clampBackupText(data.notes[date], BACKUP_LIMITS.noteLength);
      if (text.trim()) notes[date] = text;
    }

    return {
      backup: {
        sessions,
        programs,
        notes,
        migrations: {
          importV1: migrations.importV1,
          barFixV1: migrations.barFixV1
        }
      }
    };
  }

  function sessionContentKey(session) {
    return JSON.stringify({
      title: session.title,
      exercises: session.exercises.map((exercise) => ({
        n: exercise.n,
        sets: exercise.sets.map((set) => [set.w, set.r, set.t])
      }))
    });
  }

  function groupSessionsByDate(list) {
    const map = new Map();
    list.forEach((session) => {
      if (!map.has(session.date)) map.set(session.date, []);
      map.get(session.date).push(session);
    });
    return map;
  }

  function formatSessionSummary(session) {
    const exercises = session.exercises.map((exercise) => {
      const sets = exercise.sets.length
        ? exercise.sets
            .map((set) => {
              const weight =
                Number(set.w) > 0
                  ? `${formatNumber(set.w)} kg`
                  : "Body weight";
              const reps = Number(set.r) > 0 ? `${set.r} reps` : "no reps";
              return `${weight} × ${reps}`;
            })
            .join(", ")
        : "no sets";
      return `${exercise.n} (${sets})`;
    });
    return `${session.title}: ${exercises.length ? exercises.join(" · ") : "no exercises"}`;
  }

  function collectExerciseNames(sessionList, programList) {
    const names = [];
    const seen = new Set();
    const add = (value) => {
      const name = String(value === null || value === undefined ? "" : value).trim();
      if (!name || seen.has(name)) return;
      seen.add(name);
      names.push(name);
    };
    sessionList.forEach((session) => {
      session.exercises.forEach((exercise) => add(exercise.n));
    });
    programList.forEach((program) => {
      program.items.forEach((item) => add(item.n));
    });
    return names;
  }

  function localExerciseNames() {
    const names = collectExerciseNames(sessions, programs);
    if (activeWorkout) {
      const seen = new Set(names);
      activeWorkout.exercises.forEach((exercise) => {
        const name = String(
          exercise.n === null || exercise.n === undefined ? "" : exercise.n
        ).trim();
        if (!name || seen.has(name)) return;
        seen.add(name);
        names.push(name);
      });
    }
    return names;
  }

  function importedOnlyExerciseNames(imported) {
    const localNames = new Set(localExerciseNames());
    return collectExerciseNames(imported.sessions, imported.programs).filter(
      (name) => !localNames.has(name)
    );
  }

  function applyExerciseNameMap(imported, nameMap) {
    const mapped = cloneJson(imported);
    const rename = (name) => {
      const key = String(name === null || name === undefined ? "" : name).trim();
      return nameMap[key] ? nameMap[key] : name;
    };
    mapped.sessions.forEach((session) => {
      session.exercises.forEach((exercise) => {
        exercise.n = rename(exercise.n);
      });
    });
    mapped.programs.forEach((program) => {
      program.items.forEach((item) => {
        item.n = rename(item.n);
      });
    });
    return mapped;
  }

  function cloneSessionWithUniqueId(session, usedIds) {
    const copy = cloneJson(session);
    let id = typeof copy.id === "string" ? copy.id : "";
    if (!id || usedIds.has(id)) {
      do {
        id = makeId("session");
      } while (usedIds.has(id));
    }
    copy.id = id;
    usedIds.add(id);
    return copy;
  }

  function cloneProgramWithUniqueId(program, usedIds) {
    const copy = cloneJson(program);
    let id = typeof copy.id === "string" ? copy.id : "";
    if (!id || usedIds.has(id)) {
      do {
        id = makeId("program");
      } while (usedIds.has(id));
    }
    copy.id = id;
    usedIds.add(id);
    return copy;
  }

  // True when every paragraph block of `part` already sits inside `whole`.
  function noteContains(whole, part) {
    return `\n\n${whole}\n\n`.includes(`\n\n${part}\n\n`);
  }

  function computeMergePreview(importedInput, nameMap, clashChoices) {
    const imported = applyExerciseNameMap(importedInput, nameMap);
    const localByDate = groupSessionsByDate(sessions);
    const importedByDate = groupSessionsByDate(imported.sessions);
    const mergedSessions = cloneJson(sessions);
    const usedSessionIds = new Set(sessions.map((session) => session.id));
    let addedSessions = 0;
    let identicalSessions = 0;
    let removedSessions = 0;
    const clashGroups = [];

    const allDates = new Set([...localByDate.keys(), ...importedByDate.keys()]);
    Array.from(allDates)
      .sort()
      .forEach((date) => {
        const localList = localByDate.get(date) || [];
        const importedList = importedByDate.get(date) || [];
        if (importedList.length === 0) return;
        if (localList.length === 0) {
          importedList.forEach((session) => {
            mergedSessions.push(cloneSessionWithUniqueId(session, usedSessionIds));
            addedSessions += 1;
          });
          return;
        }
        const localKeys = new Set(
          localList.map((session) => sessionContentKey(session))
        );
        const differing = importedList.filter(
          (session) => !localKeys.has(sessionContentKey(session))
        );
        const identical = importedList.filter((session) =>
          localKeys.has(sessionContentKey(session))
        );
        identicalSessions += identical.length;
        if (differing.length === 0) return;

        const choice = clashChoices[date] || "phone";
        clashGroups.push({
          date,
          localSessions: localList,
          importedSessions: importedList,
          choice
        });

        if (choice === "imported") {
          const before = mergedSessions.length;
          for (let index = mergedSessions.length - 1; index >= 0; index -= 1) {
            if (mergedSessions[index].date === date) {
              mergedSessions.splice(index, 1);
            }
          }
          removedSessions += before - mergedSessions.length;
          importedList.forEach((session) => {
            mergedSessions.push(cloneSessionWithUniqueId(session, usedSessionIds));
            addedSessions += 1;
          });
        } else if (choice === "both") {
          differing.forEach((session) => {
            mergedSessions.push(cloneSessionWithUniqueId(session, usedSessionIds));
            addedSessions += 1;
          });
        }
      });

    mergedSessions.sort((a, b) => a.date.localeCompare(b.date));

    const mergedNotes = cloneJson(readNotes());
    let notesChanged = 0;
    Object.keys(imported.notes).forEach((date) => {
      const importedText = imported.notes[date];
      if (!Object.prototype.hasOwnProperty.call(mergedNotes, date)) {
        mergedNotes[date] = importedText;
        notesChanged += 1;
        return;
      }
      const localText = mergedNotes[date];
      if (localText === importedText) return;
      if (noteContains(localText, importedText)) return;
      mergedNotes[date] = noteContains(importedText, localText)
        ? importedText
        : `${localText}\n\n${importedText}`;
      notesChanged += 1;
    });

    const mergedPrograms = cloneJson(programs);
    const usedProgramIds = new Set(programs.map((program) => program.id));
    let programsAdded = 0;
    let programItemsAdded = 0;
    imported.programs.forEach((program) => {
      const existing = mergedPrograms.find(
        (candidate) => candidate.title === program.title
      );
      if (!existing) {
        mergedPrograms.push(cloneProgramWithUniqueId(program, usedProgramIds));
        programsAdded += 1;
        return;
      }
      const existingNames = new Set(existing.items.map((item) => item.n));
      program.items.forEach((item) => {
        if (existingNames.has(item.n)) return;
        existing.items.push(cloneJson(item));
        existingNames.add(item.n);
        programItemsAdded += 1;
      });
    });

    const hasChanges =
      addedSessions > 0 ||
      removedSessions > 0 ||
      notesChanged > 0 ||
      programsAdded > 0 ||
      programItemsAdded > 0;

    return {
      sessions: mergedSessions,
      programs: mergedPrograms,
      notes: mergedNotes,
      addedSessions,
      identicalSessions,
      removedSessions,
      clashGroups,
      clashCount: clashGroups.length,
      notesChanged,
      programsAdded,
      programItemsAdded,
      nothingNew: !hasChanges && clashGroups.length === 0
    };
  }

  function buildBackupPayload() {
    return {
      format: BACKUP_FORMAT,
      version: BACKUP_VERSION,
      exportedAt: new Date().toJSON(),
      data: {
        sessions: cloneJson(sessions),
        programs: cloneJson(programs),
        notes: readNotes()
      },
      migrations: {
        importV1: readStorage(IMPORT_FLAG_V1) !== null,
        barFixV1: readStorage(BAR_FIX_FLAG_V1) !== null
      }
    };
  }

  function downloadBackupFile(blob, filename) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    link.rel = "noopener";
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => {
      try {
        URL.revokeObjectURL(url);
      } catch (error) {
        // The download is already started.
      }
    }, 1000);
  }

  async function exportBackupFile() {
    const payload = buildBackupPayload();
    const json = JSON.stringify(payload, null, 2);
    const filename = `workout-backup-${localDateString()}.json`;
    const blob = new Blob([json], { type: "application/json" });
    let file = null;
    let canShare = false;
    if (typeof File === "function") {
      try {
        file = new File([blob], filename, { type: "application/json" });
        canShare =
          typeof navigator.share === "function" &&
          (typeof navigator.canShare !== "function" ||
            navigator.canShare({ files: [file] }));
      } catch (error) {
        canShare = false;
      }
    }
    if (canShare && file) {
      try {
        await navigator.share({ files: [file] });
        return "Backup shared.";
      } catch (error) {
        if (error && error.name === "AbortError") {
          return "Export cancelled.";
        }
      }
    }
    downloadBackupFile(blob, filename);
    return "Backup downloaded.";
  }

  function readBackupFileText(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ""));
      reader.onerror = () => reject(reader.error || new Error("Read failed"));
      reader.readAsText(file);
    });
  }

  function renderBackupScreen() {
    const screen = el("main", { class: "screen screen-backup" });
    screen.append(el("header", { class: "page-top" }, makeBackButton("list")));

    const card = el("section", {
      class: "backup-card",
      "aria-labelledby": "backup-title"
    });
    card.append(
      el("h1", {
        class: "backup-title",
        id: "backup-title",
        text: "Backup & merge"
      }),
      el("p", {
        class: "backup-copy",
        text: "Move your training data to another phone and merge both histories. Nothing is written until you review the preview and apply."
      })
    );

    const actions = el("div", { class: "backup-actions" });
    const exportButton = el("button", {
      class: "btn btn-primary",
      type: "button",
      text: "Export backup"
    });
    const importButton = el("button", {
      class: "btn btn-secondary",
      type: "button",
      text: "Import and merge"
    });
    const undoButton = el("button", {
      class: "btn btn-secondary",
      type: "button",
      text: "Undo last merge"
    });
    const fileInput = el("input", {
      type: "file",
      accept: ".json,application/json",
      class: "sr-only",
      "aria-label": "Choose a Workout Tracker backup file"
    });
    actions.append(exportButton, importButton, undoButton, fileInput);
    card.append(actions);
    screen.append(card);

    const statusHost = el("div", {
      class: "backup-status",
      role: "status",
      "aria-live": "polite"
    });
    const resultHost = el("div", { class: "backup-results" });
    const undoHost = el("div", { class: "backup-undo" });
    const mappingHost = el("div", { class: "backup-mapping" });
    const previewHost = el("div", { class: "backup-preview" });
    screen.append(statusHost, resultHost, undoHost, mappingHost, previewHost);

    let importedData = null;
    let nameMap = {};
    let clashChoices = {};
    let currentPreview = null;

    const updateUndoState = () => {
      undoButton.disabled = readBackupSnapshot() === null;
    };
    updateUndoState();

    const showStatus = (message, isError = false) => {
      statusHost.replaceChildren();
      if (!message) return;
      statusHost.append(
        el("p", {
          class: `backup-message${isError ? " is-error" : ""}`,
          text: message
        })
      );
    };

    const clearPreview = () => {
      importedData = null;
      nameMap = {};
      clashChoices = {};
      currentPreview = null;
      mappingHost.replaceChildren();
      previewHost.replaceChildren();
    };

    const showResult = (message) => {
      resultHost.replaceChildren();
      const resultCard = el("section", { class: "backup-card" });
      resultCard.append(
        el("h2", { class: "backup-section-title", text: "Merge result" }),
        el("p", { class: "backup-copy", text: message })
      );
      resultHost.append(resultCard);
    };

    const applyMerge = () => {
      if (!currentPreview || currentPreview.nothingNew) return;
      const snapshot = {
        sessions: cloneJson(sessions),
        programs: cloneJson(programs),
        notes: cloneJson(readNotes())
      };
      snapshot.merged = {
        sessionIds: currentPreview.sessions.map((session) => session.id),
        notes: currentPreview.notes
      };
      if (!writeJson(STORAGE_KEYS.backupBeforeMerge, snapshot)) {
        showStatus("Could not save the undo snapshot. Storage may be full.", true);
        return;
      }
      updateUndoState();
      const sessionsSaved = writeJson(
        STORAGE_KEYS.sessions,
        currentPreview.sessions
      );
      const programsSaved = writeJson(
        STORAGE_KEYS.programs,
        currentPreview.programs
      );
      const notesSaved = writeNotes(currentPreview.notes);
      if (!sessionsSaved || !programsSaved || !notesSaved) {
        showStatus(
          "The merge could not be saved completely. Storage may be full. Use Undo last merge to restore the previous data.",
          true
        );
        return;
      }
      const summary = currentPreview;
      sessions = summary.sessions;
      programs = summary.programs;
      clearPreview();
      showStatus("");
      showResult(
        `Added ${summary.addedSessions} sessions, resolved ${summary.clashCount} clashes, merged ${summary.notesChanged} notes, added ${summary.programsAdded} programs`
      );
      updateUndoState();
    };

    const renderMapping = () => {
      mappingHost.replaceChildren();
      if (!importedData) return;
      const names = importedOnlyExerciseNames(importedData);
      if (names.length === 0) return;
      const card = el("section", { class: "backup-card" });
      card.append(
        el("h2", { class: "backup-section-title", text: "Exercise names" }),
        el("p", {
          class: "backup-copy",
          text: "These names appear only in the imported file. Map them to an existing name if they are a rename."
        })
      );
      const localNames = localExerciseNames();
      names.forEach((name) => {
        const row = el("div", { class: "merge-mapping-row" });
        row.append(el("span", { class: "merge-mapping-name", text: name }));
        const select = el("select", {
          class: "merge-select",
          "aria-label": `Mapping for ${name}`
        });
        select.append(el("option", { value: "", text: "Keep as is" }));
        localNames.forEach((localName) => {
          select.append(
            el("option", {
              value: localName,
              text: `Map to ${localName}`
            })
          );
        });
        select.addEventListener("change", () => {
          if (select.value) nameMap[name] = select.value;
          else delete nameMap[name];
          renderPreview();
        });
        row.append(select);
        card.append(row);
      });
      mappingHost.append(card);
    };

    const createMergeVersion = (label, list) => {
      const block = el("div", { class: "merge-version" });
      block.append(el("p", { class: "merge-version-label", text: label }));
      list.forEach((session) => {
        block.append(
          el("p", {
            class: "merge-version-line",
            text: formatSessionSummary(session)
          })
        );
      });
      return block;
    };

    const renderPreview = () => {
      if (!importedData) return;
      currentPreview = computeMergePreview(importedData, nameMap, clashChoices);
      previewHost.replaceChildren();
      if (currentPreview.nothingNew) {
        const emptyCard = el("section", { class: "backup-card" });
        emptyCard.append(
          el("h2", { class: "backup-section-title", text: "Preview" }),
          el("p", { class: "backup-copy", text: "Nothing new to merge" })
        );
        previewHost.append(emptyCard);
        return;
      }

      const previewCard = el("section", { class: "backup-card" });
      previewCard.append(
        el("h2", { class: "backup-section-title", text: "Preview" })
      );
      const summary = el("div", { class: "backup-summary" });
      summary.append(
        el("p", {
          text: `${currentPreview.addedSessions} ${pluralize(currentPreview.addedSessions, "session")} will be added`
        }),
        el("p", {
          text: `${currentPreview.identicalSessions} identical ${pluralize(currentPreview.identicalSessions, "session")} skipped`
        })
      );
      if (currentPreview.clashCount > 0) {
        summary.append(
          el("p", {
            text: `${currentPreview.clashCount} ${pluralize(currentPreview.clashCount, "clash", "clashes")} ${currentPreview.clashCount === 1 ? "needs" : "need"} a decision`
          })
        );
      }
      if (currentPreview.notesChanged > 0) {
        summary.append(
          el("p", {
            text: `${currentPreview.notesChanged} ${pluralize(currentPreview.notesChanged, "note")} will be merged`
          })
        );
      }
      if (currentPreview.programsAdded > 0) {
        summary.append(
          el("p", {
            text: `${currentPreview.programsAdded} ${pluralize(currentPreview.programsAdded, "program")} will be added`
          })
        );
      }
      if (currentPreview.programItemsAdded > 0) {
        summary.append(
          el("p", {
            text: `${currentPreview.programItemsAdded} ${pluralize(currentPreview.programItemsAdded, "exercise")} will be appended to existing programs`
          })
        );
      }
      previewCard.append(summary);

      currentPreview.clashGroups.forEach((group) => {
        const clash = el("div", { class: "merge-clash" });
        clash.append(
          el("h3", {
            class: "merge-clash-date",
            text: formatFullDateForLabel(group.date)
          })
        );
        clash.append(createMergeVersion("This phone", group.localSessions));
        clash.append(createMergeVersion("Imported", group.importedSessions));
        const choices = el("div", { class: "merge-choices" });
        [
          ["phone", "Keep this phone"],
          ["imported", "Keep imported"],
          ["both", "Keep both"]
        ].forEach(([value, label]) => {
          const button = el("button", {
            class: `merge-choice${group.choice === value ? " is-selected" : ""}`,
            type: "button",
            text: label,
            "aria-pressed": group.choice === value ? "true" : "false"
          });
          button.addEventListener("click", () => {
            clashChoices[group.date] = value;
            renderPreview();
          });
          choices.append(button);
        });
        clash.append(choices);
        previewCard.append(clash);
      });

      const actionsRow = el("div", { class: "backup-apply" });
      const applyButton = el("button", {
        class: "btn btn-primary",
        type: "button",
        text: "Apply merge"
      });
      const cancelButton = el("button", {
        class: "btn btn-secondary",
        type: "button",
        text: "Cancel"
      });
      applyButton.addEventListener("click", applyMerge);
      cancelButton.addEventListener("click", () => {
        clearPreview();
        showStatus("Merge cancelled. Nothing was changed.");
      });
      actionsRow.append(cancelButton, applyButton);
      previewCard.append(actionsRow);
      previewHost.append(previewCard);
    };

    const handleImportFile = async (file) => {
      if (!file) return;
      showStatus("");
      resultHost.replaceChildren();
      undoHost.replaceChildren();
      clearPreview();
      if (file.size > BACKUP_MAX_BYTES) {
        showStatus("Backup file is too large. The limit is 5 MB.", true);
        return;
      }
      let text;
      try {
        text = await readBackupFileText(file);
      } catch (error) {
        showStatus("The backup file could not be read.", true);
        return;
      }
      let parsed;
      try {
        parsed = JSON.parse(text);
      } catch (error) {
        showStatus("This file is not valid JSON.", true);
        return;
      }
      const normalized = normalizeBackupUpload(parsed);
      if (normalized.error) {
        showStatus(normalized.error, true);
        return;
      }
      const backup = normalized.backup;
      if (!backup.migrations.importV1 || !backup.migrations.barFixV1) {
        showStatus(
          "Update the app on the other phone, open it once, then export again.",
          true
        );
        return;
      }
      importedData = backup;
      nameMap = {};
      clashChoices = {};
      renderMapping();
      renderPreview();
    };

    fileInput.addEventListener("change", () => {
      const file = fileInput.files && fileInput.files[0];
      fileInput.value = "";
      handleImportFile(file).catch(() => {
        showStatus("The backup could not be imported.", true);
      });
    });
    importButton.addEventListener("click", () => fileInput.click());

    exportButton.addEventListener("click", async () => {
      try {
        const message = await exportBackupFile();
        if (message) showStatus(message);
      } catch (error) {
        showStatus("The backup could not be exported.", true);
      }
    });

    undoButton.addEventListener("click", () => {
      undoHost.replaceChildren();
      const snapshot = readBackupSnapshot();
      if (!snapshot) {
        updateUndoState();
        return;
      }
      const undoCard = el("section", { class: "backup-card" });
      undoCard.append(
        el("h2", { class: "backup-section-title", text: "Undo last merge" }),
        el("p", {
          class: "backup-copy",
          text: describeUndo(buildUndoState(snapshot))
        })
      );
      const actionsRow = el("div", { class: "backup-apply" });
      const cancelButton = el("button", {
        class: "btn btn-secondary",
        type: "button",
        text: "Cancel"
      });
      const restoreButton = el("button", {
        class: "btn btn-primary",
        type: "button",
        text: "Restore backup"
      });
      cancelButton.addEventListener("click", () => undoHost.replaceChildren());
      restoreButton.addEventListener("click", () => {
        const stored = readBackupSnapshot();
        if (!stored) {
          undoHost.replaceChildren();
          updateUndoState();
          return;
        }
        const current = buildUndoState(stored);
        const sessionsSaved = writeJson(STORAGE_KEYS.sessions, current.sessions);
        const programsSaved = writeJson(STORAGE_KEYS.programs, current.programs);
        const notesSaved = writeNotes(current.notes);
        if (!sessionsSaved || !programsSaved || !notesSaved) {
          showStatus("The undo could not be saved. Storage may be full.", true);
          return;
        }
        sessions = cloneJson(current.sessions);
        programs = cloneJson(current.programs);
        removeStorage(STORAGE_KEYS.backupBeforeMerge);
        undoHost.replaceChildren();
        clearPreview();
        showStatus("");
        showResult("Last merge undone.");
        updateUndoState();
      });
      actionsRow.append(cancelButton, restoreButton);
      undoCard.append(actionsRow);
      undoHost.append(undoCard);
    });

    return screen;
  }

  /* -----------------------------------------------------------------------
     Screen Wake Lock
     ----------------------------------------------------------------------- */

  function supportsWakeLock() {
    return (
      typeof navigator !== "undefined" &&
      navigator.wakeLock &&
      typeof navigator.wakeLock.request === "function"
    );
  }

  function syncWakeForActiveWorkout() {
    if (!activeWorkout || currentView !== "work") return;
    if (document.visibilityState !== "visible") return;
    if (!supportsWakeLock() || wakeLock || wakeLockRequest) return;
    try {
      wakeLockRequest = navigator.wakeLock.request("screen");
      wakeLockRequest
        .then((sentinel) => {
          wakeLockRequest = null;
          if (
            currentView !== "work" ||
            !activeWorkout ||
            document.visibilityState !== "visible"
          ) {
            try {
              sentinel.release();
            } catch (error) {
              // A released or inactive sentinel is harmless.
            }
            return;
          }
          wakeLock = sentinel;
          sentinel.addEventListener("release", () => {
            if (wakeLock === sentinel) wakeLock = null;
          });
        })
        .catch(() => {
          wakeLockRequest = null;
        });
    } catch (error) {
      wakeLockRequest = null;
      wakeLock = null;
    }
  }

  function releaseWakeLock() {
    const sentinel = wakeLock;
    wakeLock = null;
    if (!sentinel) return;
    try {
      const result = sentinel.release();
      if (result && typeof result.catch === "function") {
        result.catch(() => {});
      }
    } catch (error) {
      // Wake locks are best-effort.
    }
  }

  /* -----------------------------------------------------------------------
     Service worker and global lifecycle
     ----------------------------------------------------------------------- */

  function registerServiceWorker() {
    if (!("serviceWorker" in navigator)) return;
    const host = window.location.hostname;
    const secure =
      window.location.protocol === "https:" ||
      host === "localhost" ||
      host === "127.0.0.1" ||
      host === "[::1]";
    if (!secure) return;
    window.addEventListener(
      "load",
      () => {
        navigator.serviceWorker.register("./sw.js").catch(() => {
          // A failed registration is non-fatal; the app still runs offline
          // only when the browser has already cached the page.
        });
      },
      { once: true }
    );
  }

  function bindGlobalEvents() {
    window.addEventListener("popstate", scheduleRouteRender);
    window.addEventListener("hashchange", scheduleRouteRender);
    window.addEventListener("resize", placeBubble);

    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState !== "visible") return;
      if (currentView === "work" && activeWorkout) {
        syncWakeForActiveWorkout();
        if (activeWorkout.timer && activeWorkout.timer.running) {
          paintTimer();
          startTimerIntervalIfNeeded();
        }
      }
    });
  }

  function boot() {
    fixImportedBarWeightsV1();
    importHistoryV1();
    importHistoryV2();
    loadData();
    setInitialRoute();
    bindGlobalEvents();
    renderRoute();
    registerServiceWorker();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot, { once: true });
  } else {
    boot();
  }
})();
