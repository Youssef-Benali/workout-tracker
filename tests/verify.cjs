"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright");
const { startServer, ROOT } = require("./server.cjs");

const results = [];
const temporaryDir = path.join(ROOT, ".tmp");

function makeStringSanitizer() {
  return (value) => String(value || "").replace(/\s+/g, " ").trim();
}

function localDateParts(date = new Date()) {
  const pad = (value) => String(value).padStart(2, "0");
  return {
    year: date.getFullYear(),
    month: date.getMonth(),
    day: date.getDate(),
    date: `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
  };
}

async function main() {
  fs.mkdirSync(temporaryDir, { recursive: true });
  const { server, baseUrl } = await startServer();
  const browser = await chromium.launch({ headless: true });
  const sanitize = makeStringSanitizer();

  async function newPage(options = {}) {
    const {
      viewport = { width: 390, height: 844 },
      colorScheme = "light",
      serviceWorkers = "allow",
      startPath = "/",
      importHistory = false,
      importV2 = false
    } = options;
    const context = await browser.newContext({
      viewport,
      colorScheme,
      locale: "en-GB",
      timezoneId: "Europe/Brussels",
      serviceWorkers
    });
    if (!importV2) {
      // Only the dedicated scenario sees the later 24 Nov import.
      await context.addInitScript(() => {
        try {
          window.localStorage.setItem("importV2", "1");
        } catch (error) {
          // A scenario will fail if storage is unexpectedly unavailable.
        }
      });
    }
    if (!importHistory) {
      // Most scenarios exercise a device that has already completed the
      // one-time historical import; the import scenarios opt back in.
      await context.addInitScript(() => {
        try {
          window.localStorage.setItem("importV1", "1");
        } catch (error) {
          // A scenario will fail if storage is unexpectedly unavailable.
        }
      });
    }
    const page = await context.newPage();
    const errors = [];
    page.on("console", (message) => {
      if (message.type() === "error") {
        errors.push(`console.error: ${message.text()}`);
      }
    });
    page.on("pageerror", (error) => {
      errors.push(`pageerror: ${error.message}`);
    });
    await page.goto(`${baseUrl}${startPath}`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector(".screen");
    return { context, page, errors, baseUrl, options, startPath };
  }

  async function clickIcon(page, label) {
  const toggle = page.locator(".work-menu-toggle");
  if ((await toggle.count()) && (await toggle.getAttribute("aria-expanded")) === "false") {
    await toggle.click();
  }
  await page.getByLabel(label, { exact: true }).click();
}

async function scenario(name, fn, options = {}) {
    const session = await newPage(options);
    const { page, errors } = session;
    try {
      await fn(session);
      await page.waitForTimeout(40);
      assert.deepEqual(errors, [], `Browser console/page errors:\n${errors.join("\n")}`);
      results.push({ name, ok: true });
      console.log(`PASS  ${name}`);
    } catch (error) {
      results.push({ name, ok: false, error });
      console.error(`FAIL  ${name}`);
      console.error(error && error.stack ? error.stack : error);
      try {
        const slug = name
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/(^-|-$)/g, "");
        await page.screenshot({
          path: path.join(temporaryDir, `failure-${slug}.png`),
          fullPage: true
        });
      } catch (screenshotError) {
        // A page may have crashed; the failure is already recorded.
      }
    } finally {
      await session.context.close();
    }
  }

  async function readStore(page, key) {
    return page.evaluate((storageKey) => {
      const raw = localStorage.getItem(storageKey);
      if (raw === null) return null;
      try {
        return JSON.parse(raw);
      } catch (error) {
        return { __invalidJson: true };
      }
    }, key);
  }

  async function getInputValues(page, selector) {
    return page.locator(selector).evaluateAll((elements) =>
      elements.map((element) => element.value)
    );
  }

  async function openUpperEditor(page) {
    await page.locator(".program-card").first().click();
    await page.waitForSelector(".screen-editor");
    await page.waitForFunction(() => location.hash === "#program");
  }

  async function openWorkoutIdle(page) {
    await page.getByLabel("Open workout", { exact: true }).click();
    await page.waitForSelector(".screen-work-idle");
    await page.waitForFunction(() => location.hash === "#work");
  }

  async function startUpperFromIdle(page) {
    await openWorkoutIdle(page);
    await page.getByRole("button", { name: "Start Upper workout" }).click();
    await page.waitForSelector(".screen-work-active");
    await page.waitForFunction(() => location.hash === "#work");
  }

  async function startUpperFromList(page) {
    await openWorkoutIdle(page);
    await page.getByRole("button", { name: "Start Upper workout" }).click();
    await page.waitForSelector(".screen-work-active");
  }

  async function localToday(page) {
    return page.evaluate(() => {
      const pad = (value) => String(value).padStart(2, "0");
      const date = new Date();
      return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
    });
  }

  async function installVibrationSpy(page) {
    await page.evaluate(() => {
      window.__vibrations = [];
      try {
        Object.defineProperty(navigator, "vibrate", {
          configurable: true,
          value: (pattern) => {
            window.__vibrations.push(pattern);
            return true;
          }
        });
      } catch (error) {
        window.__vibrationsUnavailable = true;
      }
    });
  }

  async function storageKeys(page) {
    return page.evaluate(() => Object.keys(localStorage).sort());
  }

  async function openCalendar(page) {
    await clickIcon(page, "Open training calendar");
    await page.waitForSelector(".screen-calendar");
  }

  async function selectCalendarDay(page, day) {
    await page
      .locator(".day:not(.is-blank)", {
        has: page.locator(".day-number", { hasText: new RegExp(`^${day}$`) })
      })
      .click();
    await page.waitForTimeout(20);
  }

  async function openCalendarSession(page, day) {
    await selectCalendarDay(page, day);
    await page.locator(".session-head").first().click();
    await page.waitForTimeout(20);
  }

  function exactTextPattern(value) {
    return new RegExp(
      `^${String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`
    );
  }

  function calendarExerciseRow(page, name) {
    return page.locator(".session-exercise.is-editable", {
      has: page.locator(".session-ex-name", {
        hasText: exactTextPattern(name)
      })
    });
  }

  function progressExerciseRow(page, name) {
    return page.locator(".progress-row.is-editable", {
      has: page.locator(".progress-name", {
        hasText: exactTextPattern(name)
      })
    });
  }

  function makeBackupPayload({
    sessions: backupSessions,
    programs: backupPrograms,
    notes: backupNotes,
    importV1 = true,
    barFixV1 = true
  }) {
    return {
      format: "workout-tracker-backup",
      version: 1,
      exportedAt: new Date().toISOString(),
      data: {
        sessions: backupSessions,
        programs: backupPrograms,
        notes: backupNotes
      },
      migrations: { importV1, barFixV1 }
    };
  }

  async function seedBackupData(page, data) {
    await page.evaluate((payload) => {
      localStorage.setItem("importV1", "1");
      localStorage.setItem("barFixV1", "1");
      localStorage.setItem("wt.v1.sessions", JSON.stringify(payload.sessions));
      localStorage.setItem("wt.v1.programs", JSON.stringify(payload.programs));
      localStorage.setItem("notes", JSON.stringify(payload.notes));
      localStorage.removeItem("backupBeforeMerge");
      location.hash = "#list";
    }, data);
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector(".screen-list");
  }

  async function openBackupPage(page) {
    await page.getByLabel("Backup & merge", { exact: true }).click();
    await page.waitForSelector(".screen-backup");
  }

  async function uploadBackupFile(page, payload) {
    const buffer = Buffer.isBuffer(payload)
      ? payload
      : Buffer.from(
          typeof payload === "string" ? payload : JSON.stringify(payload)
        );
    await page.locator('input[type="file"]').setInputFiles({
      name: "workout-backup-test.json",
      mimeType: "application/json",
      buffer
    });
    await page.waitForTimeout(100);
  }

  async function readBackupStores(page) {
    return page.evaluate(() => ({
      sessions: JSON.parse(localStorage.getItem("wt.v1.sessions") || "[]"),
      programs: JSON.parse(localStorage.getItem("wt.v1.programs") || "[]"),
      notes: JSON.parse(localStorage.getItem("notes") || "{}"),
      snapshot: localStorage.getItem("backupBeforeMerge")
    }));
  }

  /* ---------------------------------------------------------------------
     1. First run
     --------------------------------------------------------------------- */

  await scenario("First run seeds programs and imports the seven historical sessions", async ({ page }) => {
    assert.deepEqual(await storageKeys(page), [
      "barFixV1",
      "importV1",
      "importV2",
      "wt.v1.programs",
      "wt.v1.sessions"
    ]);
    assert.equal(await page.evaluate(() => localStorage.getItem("importV1")), "1");
    assert.equal(await page.evaluate(() => localStorage.getItem("barFixV1")), "1");
    assert.equal(await readStore(page, "wt.v1.active"), null);
    assert.equal(await readStore(page, "wt.v1.settings"), null);

    const imported = await readStore(page, "wt.v1.sessions");
    assert.equal(Array.isArray(imported), true);
    assert.equal(imported.length, 7);
    assert.deepEqual(
      imported.map((session) => session.date),
      [
        "2026-11-05",
        "2026-11-07",
        "2026-11-10",
        "2026-11-12",
        "2026-11-14",
        "2026-11-17",
        "2026-11-19"
      ]
    );

    const programCards = page.locator(".program-card");
    assert.equal(await programCards.count(), 2);
    assert.equal(
      sanitize(await programCards.nth(0).locator(".program-card-title").textContent()),
      "Upper"
    );
    assert.equal(
      sanitize(await programCards.nth(1).locator(".program-card-title").textContent()),
      "Lower"
    );
    assert.equal(
      sanitize(await programCards.nth(0).locator(".program-card-meta").textContent()),
      "5 exercises"
    );

    const seeded = await readStore(page, "wt.v1.programs");
    assert.deepEqual(
      seeded.map((program) => program.title),
      ["Upper", "Lower"]
    );
    assert.deepEqual(
      seeded[0].items.map((item) => [item.n, item.w, item.sets]),
      [
        ["Bench", 67.5, 3],
        ["Lat Pull Down", 59, 3],
        ["Lateral raise", 10, 2],
        ["Biceps curl", 14, 2],
        ["Triceps cable", 27, 2]
      ]
    );
    assert.deepEqual(
      seeded[1].items.map((item) => [item.n, item.w, item.sets]),
      [
        ["Squat", 77.5, 3],
        ["Leg curl", 42.5, 3],
        ["Calve", 70, 2],
        ["Abs", 0, 2],
        ["Elevation (lombaire)", 0, 2]
      ]
    );

    const quickLinkLabels = await page
      .locator(".header-actions button")
      .evaluateAll((buttons) => buttons.map((button) => button.getAttribute("aria-label")));
    assert.deepEqual(quickLinkLabels, [
      "Open workout",
      "Open training calendar",
      "Open progress",
      "Backup & merge"
    ]);

    await clickIcon(page, "Open progress");
    await page.waitForSelector(".screen-progress");
    assert.equal(await page.locator(".progress-row").count(), 10);
    assert.deepEqual(
      await page
        .locator(".progress-name")
        .evaluateAll((elements) => elements.map((element) => element.textContent.trim())),
      [
        "Squat",
        "Leg curl",
        "Calve",
        "Abs",
        "Elevation (lombaire)",
        "Bench",
        "Lat Pull Down",
        "Lateral raise",
        "Biceps curl",
        "Triceps cable"
      ]
    );

    await page.goBack();
    await page.waitForSelector(".screen-list");

    await clickIcon(page, "Open training calendar");
    await page.waitForSelector(".screen-calendar");
    assert.equal(sanitize(await page.locator(".month-sub").textContent()), "7 trained days");
    assert.equal(await page.locator(".day.is-trained").count(), 7);
    assert.deepEqual(
      await page
        .locator(".day.is-trained .day-number")
        .evaluateAll((elements) => elements.map((element) => element.textContent.trim())),
      ["5", "7", "10", "12", "14", "17", "19"]
    );
    assert.equal(
      sanitize(await page.locator(".day.is-selected .day-number").textContent()),
      "19"
    );
    assert.equal(await page.locator(".session-card").count(), 1);
    assert.equal(sanitize(await page.locator(".session-title").first().textContent()), "Lower");
    await page.locator(".session-head").click();
    const bodyText = sanitize(await page.locator(".session-body").first().textContent());
    assert.match(bodyText, /Squat/);
    assert.match(bodyText, /75 kg/);
    assert.match(bodyText, /7, 6, 7 reps/);
    assert.match(bodyText, /Leg curl/);
    assert.match(bodyText, /25 kg/);
  }, { importHistory: true });

  await scenario("Historical import stores the exact sessions, sets and weights", async ({ page }) => {
    const sessions = await readStore(page, "wt.v1.sessions");
    assert.equal(sessions.length, 7);
    assert.deepEqual(
      sessions.map((session) => ({
        date: session.date,
        title: session.title,
        exercises: session.exercises.map((exercise) => [
          exercise.n,
          exercise.sets.map((set) => [set.w, set.r])
        ])
      })),
      [
        {
          date: "2026-11-05",
          title: "Lower",
          exercises: [
            ["Squat", [[35, 2]]],
            ["Leg curl", [[39, 0]]],
            ["Calve", [[0, 0]]],
            ["Abs", [[0, 0]]],
            ["Elevation (lombaire)", [[0, 0]]]
          ]
        },
        {
          date: "2026-11-07",
          title: "Upper",
          exercises: [
            ["Bench", [[67.5, 0]]],
            ["Lat Pull Down", [[59, 0]]],
            ["Lateral raise", [[10, 0]]],
            ["Biceps curl", [[14, 0]]],
            ["Triceps cable", [[27, 0]]]
          ]
        },
        {
          date: "2026-11-10",
          title: "Lower",
          exercises: [
            ["Squat", [[80, 0]]],
            ["Romanian deadlift", [[60, 0]]],
            ["Calve", [[20, 0]]],
            ["Abs", [[32, 0]]],
            ["Elevation (lombaire)", [[10, 0]]]
          ]
        },
        {
          date: "2026-11-12",
          title: "Upper",
          exercises: [
            ["Bench", [[90, 8], [90, 8], [90, 6]]],
            ["Lat Pull Down", [[52, 8], [59, 8], [59, 8]]],
            ["Lateral raise", [[10, 10], [10, 8]]],
            ["Biceps curl", [[12, 8], [12, 5]]],
            ["Triceps cable", [[22.5, 10], [22.5, 10]]],
            ["Dorian biceps", [[10, 0]]]
          ]
        },
        {
          date: "2026-11-14",
          title: "Lower",
          exercises: [
            ["Squat", [[85, 6], [85, 6], [85, 6]]],
            ["Leg curl", [[32, 6], [32, 6]]],
            ["Calve", [[20, 8], [20, 8], [20, 8]]],
            ["Abs", [[36, 8], [36, 8]]],
            ["Elevation (lombaire)", [[10, 8], [10, 8]]]
          ]
        },
        {
          date: "2026-11-17",
          title: "Upper",
          exercises: [
            ["Bench", [[72.5, 8], [72.5, 6], [72.5, 6]]],
            ["Lat Pull Down", [[66, 8], [66, 8], [66, 6]]],
            ["Lateral raise", [[10, 8], [10, 8]]],
            ["Biceps curl", [[14, 6], [12, 8]]],
            ["Triceps cable", [[29.3, 8], [29.3, 4], [27, 3]]]
          ]
        },
        {
          date: "2026-11-19",
          title: "Lower",
          exercises: [
            ["Squat", [[75, 7], [75, 6], [75, 7]]],
            ["Leg curl", [[18, 7], [18, 8], [18, 6], [25, 1]]],
            ["Calve", [[25, 8], [30, 8]]],
            ["Abs", [[50, 8], [54, 8]]],
            ["Elevation (lombaire)", [[15, 8], [20, 8]]]
          ]
        }
      ]
    );

    assert.equal(
      sessions.every(
        (session) =>
          typeof session.id === "string" &&
          session.id.startsWith("import-v1-") &&
          session.exercises.every((exercise) =>
            exercise.sets.every(
              (set) =>
                typeof set.w === "number" &&
                typeof set.r === "number" &&
                set.t === "00:00"
            )
          )
      ),
      true
    );

    const programs = await readStore(page, "wt.v1.programs");
    const programNames = programs.flatMap((program) =>
      program.items.map((item) => item.n)
    );
    assert.deepEqual(programNames, [
      "Bench",
      "Lat Pull Down",
      "Lateral raise",
      "Biceps curl",
      "Triceps cable",
      "Squat",
      "Leg curl",
      "Calve",
      "Abs",
      "Elevation (lombaire)"
    ]);
    assert.equal(await page.evaluate(() => localStorage.getItem("barFixV1")), "1");
  }, { importHistory: true });

  await scenario("Historical import renders unknown reps without inventing values", async ({ page }) => {
    await clickIcon(page, "Open training calendar");
    await page.waitForSelector(".screen-calendar");

    const selectDay = async (day) => {
      await page
        .locator(".day:not(.is-blank)", {
          has: page.locator(".day-number", { hasText: new RegExp(`^${day}$`) })
        })
        .click();
      await page.waitForTimeout(20);
      await page.locator(".session-head").first().click();
      await page.waitForTimeout(20);
    };

    await selectDay("10");
    let body = sanitize(await page.locator(".session-body").first().textContent());
    assert.match(body, /Squat/);
    assert.match(body, /80 kg/);
    assert.match(body, /Romanian deadlift/);
    assert.doesNotMatch(body, /\b1 reps\b/);
    assert.deepEqual(
      await page
        .locator(".session-ex-reps")
        .evaluateAll((elements) => elements.map((element) => element.textContent)),
      ["", "", "", "", ""]
    );

    await selectDay("5");
    body = sanitize(await page.locator(".session-body").first().textContent());
    assert.match(body, /35 kg/);
    assert.match(body, /2 reps/);
    assert.match(body, /39 kg/);
    assert.match(body, /Body weight/);
    assert.doesNotMatch(body, /\b1 reps\b/);
  }, { importHistory: true });

  await scenario("Historical import never duplicates sessions and keeps its flag", async ({ page }) => {
    const before = await readStore(page, "wt.v1.sessions");
    assert.equal(before.length, 7);

    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector(".screen-list");
    const after = await readStore(page, "wt.v1.sessions");
    assert.deepEqual(after, before);
    assert.equal(after.length, 7);
    assert.equal(new Set(after.map((session) => session.date)).size, 7);
    assert.equal(await page.evaluate(() => localStorage.getItem("importV1")), "1");

    await page.evaluate(() => localStorage.removeItem("wt.v1.sessions"));
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector(".screen-list");
    assert.equal(await readStore(page, "wt.v1.sessions"), null);
  }, { importHistory: true });

  await scenario("Historical import skips a date that already has a session", async ({ page }) => {
    const existing = {
      id: "phone-17-nov",
      date: "2026-11-17",
      title: "Upper",
      exercises: [
        { n: "Bench", sets: [{ r: 5, w: 60, t: "07:30" }] }
      ]
    };
    await page.evaluate((session) => {
      localStorage.setItem("wt.v1.sessions", JSON.stringify([session]));
      localStorage.setItem("wt.v1.settings", JSON.stringify({ break: 60 }));
      localStorage.setItem("notes", JSON.stringify({ "2026-11-17": "keep this note" }));
      localStorage.setItem("keepMe", "yes");
      localStorage.removeItem("importV1");
    }, existing);
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector(".screen-list");

    const sessions = await readStore(page, "wt.v1.sessions");
    assert.equal(sessions.length, 7);
    assert.deepEqual(
      sessions.map((session) => session.date),
      [
        "2026-11-05",
        "2026-11-07",
        "2026-11-10",
        "2026-11-12",
        "2026-11-14",
        "2026-11-17",
        "2026-11-19"
      ]
    );
    assert.deepEqual(
      sessions.find((session) => session.date === "2026-11-17"),
      existing
    );
    assert.equal(await page.evaluate(() => localStorage.getItem("importV1")), "1");
    assert.deepEqual(await readStore(page, "wt.v1.settings"), { break: 60 });
    assert.deepEqual(await readStore(page, "notes"), {
      "2026-11-17": "keep this note"
    });
    assert.equal(await page.evaluate(() => localStorage.getItem("keepMe")), "yes");

    await clickIcon(page, "Open training calendar");
    await page.waitForSelector(".screen-calendar");
    assert.equal(sanitize(await page.locator(".month-sub").textContent()), "7 trained days");
    const day17 = page.locator(".day:not(.is-blank)", { hasText: "17" });
    assert.equal(await day17.count(), 1);
    await day17.click();
    await page.waitForTimeout(20);
    assert.equal(await page.locator(".session-card").count(), 1);
    assert.equal(sanitize(await page.locator(".session-title").textContent()), "Upper");
    await page.locator(".session-head").click();
    const body = sanitize(await page.locator(".session-body").textContent());
    assert.match(body, /Bench/);
    assert.match(body, /60 kg/);
    assert.match(body, /5 reps/);
  }, { importHistory: true });

  await scenario("Bar-weight migration fixes existing imported sessions exactly once", async ({ page }) => {
    const beforePrograms = await readStore(page, "wt.v1.programs");
    await page.evaluate(() => {
      const sessions = JSON.parse(localStorage.getItem("wt.v1.sessions"));
      const oldWeights = {
        "2026-11-05": { Squat: 15 },
        "2026-11-10": { Squat: 60 },
        "2026-11-12": { Bench: 70 },
        "2026-11-14": { Squat: 65 }
      };
      sessions.forEach((session) => {
        const byName = oldWeights[session.date];
        if (!byName) return;
        session.exercises.forEach((exercise) => {
          if (!Object.prototype.hasOwnProperty.call(byName, exercise.n)) return;
          exercise.sets.forEach((set) => {
            set.w = byName[exercise.n];
          });
        });
      });
      const day5 = sessions.find((session) => session.date === "2026-11-05");
      day5.exercises.push({
        n: "Bench",
        sets: [{ r: 0, w: 0, t: "00:00" }]
      });
      sessions.push({
        id: "user-session-20-nov",
        date: "2026-11-20",
        title: "Upper",
        exercises: [{ n: "Bench", sets: [{ r: 5, w: 60, t: "09:00" }] }]
      });
      localStorage.setItem("wt.v1.sessions", JSON.stringify(sessions));
      localStorage.setItem("importV1", "1");
      localStorage.removeItem("barFixV1");
    });
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector(".screen-list");

    const sessions = await readStore(page, "wt.v1.sessions");
    const byDate = new Map(sessions.map((session) => [session.date, session]));
    const find = (date, name) =>
      byDate.get(date).exercises.find((exercise) => exercise.n === name);
    assert.deepEqual(
      find("2026-11-05", "Squat").sets.map((set) => [set.w, set.r]),
      [[35, 2]]
    );
    assert.deepEqual(
      find("2026-11-10", "Squat").sets.map((set) => [set.w, set.r]),
      [[80, 0]]
    );
    assert.deepEqual(
      find("2026-11-12", "Bench").sets.map((set) => [set.w, set.r]),
      [[90, 8], [90, 8], [90, 6]]
    );
    assert.deepEqual(
      find("2026-11-14", "Squat").sets.map((set) => [set.w, set.r]),
      [[85, 6], [85, 6], [85, 6]]
    );
    assert.deepEqual(
      find("2026-11-07", "Bench").sets.map((set) => [set.w, set.r]),
      [[67.5, 0]]
    );
    assert.deepEqual(
      find("2026-11-17", "Bench").sets.map((set) => [set.w, set.r]),
      [[72.5, 8], [72.5, 6], [72.5, 6]]
    );
    assert.deepEqual(
      find("2026-11-19", "Squat").sets.map((set) => [set.w, set.r]),
      [[75, 7], [75, 6], [75, 7]]
    );
    assert.deepEqual(
      find("2026-11-10", "Romanian deadlift").sets.map((set) => [set.w, set.r]),
      [[60, 0]]
    );
    assert.deepEqual(
      find("2026-11-05", "Bench").sets.map((set) => [set.w, set.r]),
      [[0, 0]]
    );
    assert.deepEqual(
      find("2026-11-20", "Bench").sets.map((set) => [set.w, set.r]),
      [[60, 5]]
    );
    assert.equal(await page.evaluate(() => localStorage.getItem("barFixV1")), "1");
    assert.equal(await page.evaluate(() => localStorage.getItem("importV1")), "1");
    assert.deepEqual(await readStore(page, "wt.v1.programs"), beforePrograms);

    const afterFirstRun = await readStore(page, "wt.v1.sessions");
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector(".screen-list");
    assert.deepEqual(await readStore(page, "wt.v1.sessions"), afterFirstRun);
    assert.equal(await page.evaluate(() => localStorage.getItem("barFixV1")), "1");
  }, { importHistory: true });

  /* ---------------------------------------------------------------------
     2. Program editor: save state, add, rename, delete, discard
     --------------------------------------------------------------------- */

  await scenario("Program editor supports add, rename, delete and save states", async ({ page }) => {
    await openUpperEditor(page);
    assert.equal(await page.locator(".back-button").isVisible(), true);
    assert.equal(sanitize(await page.locator(".editor-title").inputValue()), "Upper");
    assert.equal(await page.locator(".exercise-row").count(), 5);

    const saveButton = page.locator(".editor-actions button").nth(0);
    const startButton = page.locator(".editor-actions button").nth(1);
    assert.equal(sanitize(await saveButton.textContent()), "Saved");
    assert.equal(await saveButton.isDisabled(), true);
    assert.equal(await startButton.isEnabled(), true);

    await page.locator(".editor-title").fill("Upper A");
    assert.equal(sanitize(await saveButton.textContent()), "Save program");
    assert.equal(await saveButton.isEnabled(), true);
    await saveButton.click();
    assert.equal(sanitize(await saveButton.textContent()), "Saved");
    assert.equal(await saveButton.isDisabled(), true);
    let stored = await readStore(page, "wt.v1.programs");
    assert.equal(stored[0].title, "Upper A");

    await page.getByRole("button", { name: "Add exercise", exact: true }).click();
    assert.equal(await page.locator(".exercise-row").count(), 6);
    await page.waitForFunction(
      () => document.activeElement && document.activeElement.classList.contains("exercise-name")
    );
    await page.locator(".exercise-name").last().fill("Face pull");

    const firstInput = page.locator(".exercise-name").first();
    await firstInput.fill("Bench Press");

    const namesBeforeDelete = await getInputValues(page, ".exercise-name");
    const bicepsIndex = namesBeforeDelete.indexOf("Biceps curl");
    assert.notEqual(bicepsIndex, -1);
    await page.locator(".row-remove").nth(bicepsIndex).click();
    assert.equal(await page.locator(".exercise-row").count(), 5);
    const namesAfterDelete = await getInputValues(page, ".exercise-name");
    assert.equal(namesAfterDelete.includes("Biceps curl"), false);
    assert.equal(namesAfterDelete.includes("Face pull"), true);

    assert.equal(sanitize(await saveButton.textContent()), "Save program");
    await saveButton.click();
    assert.equal(sanitize(await saveButton.textContent()), "Saved");
    stored = await readStore(page, "wt.v1.programs");
    assert.equal(stored[0].title, "Upper A");
    assert.equal(stored[0].items[0].n, "Bench Press");
    assert.equal(stored[0].items.some((item) => item.n === "Biceps curl"), false);
    assert.equal(stored[0].items.some((item) => item.n === "Face pull"), true);

    await page.locator(".editor-title").fill("Discard me");
    assert.equal(sanitize(await saveButton.textContent()), "Save program");
    await page.locator(".back-button").click();
    await page.waitForSelector(".screen-list");
    assert.equal(
      sanitize(await page.locator(".program-card-title").first().textContent()),
      "Upper A"
    );
    await page.locator(".program-card").first().click();
    await page.waitForSelector(".screen-editor");
    assert.equal(sanitize(await page.locator(".editor-title").inputValue()), "Upper A");
  });

  /* ---------------------------------------------------------------------
     3. Pointer and keyboard reorder
     --------------------------------------------------------------------- */

  await scenario("Exercises reorder with pointer drag and keyboard", async ({ page }) => {
    await openUpperEditor(page);
    const initialNames = await getInputValues(page, ".exercise-name");
    assert.deepEqual(initialNames.slice(0, 3), ["Bench", "Lat Pull Down", "Lateral raise"]);

    const handle = page.locator(".drag-handle").first();
    assert.equal(
      await handle.evaluate((element) => getComputedStyle(element).touchAction),
      "none"
    );
    const handleBox = await handle.boundingBox();
    assert.ok(handleBox);
    const startX = handleBox.x + handleBox.width / 2;
    const startY = handleBox.y + handleBox.height / 2;

    await page.mouse.move(startX, startY);
    await page.mouse.down();
    await page.mouse.move(startX, startY + 100, { steps: 12 });

    assert.equal(await page.locator(".exercise-row.is-dragging").count(), 1);
    const dragTransform = await page
      .locator(".exercise-row.is-dragging")
      .evaluate((element) => element.style.transform);
    assert.notEqual(dragTransform, "");
    const namesDuringDrag = await getInputValues(page, ".exercise-name");
    assert.deepEqual(namesDuringDrag.slice(0, 2), ["Lat Pull Down", "Bench"]);

    await page.mouse.up();
    assert.equal(await page.locator(".exercise-row.is-dragging").count(), 0);
    const afterPointer = await getInputValues(page, ".exercise-name");
    assert.deepEqual(afterPointer.slice(0, 2), ["Lat Pull Down", "Bench"]);

    const saveButton = page.locator(".editor-actions button").nth(0);
    assert.equal(await saveButton.isEnabled(), true);
    await saveButton.click();
    let stored = await readStore(page, "wt.v1.programs");
    assert.deepEqual(
      stored[0].items.slice(0, 2).map((item) => item.n),
      ["Lat Pull Down", "Bench"]
    );

    const secondHandle = page.locator(".exercise-row").nth(1).locator(".drag-handle");
    await secondHandle.focus();
    await page.keyboard.press("ArrowUp");
    const afterKeyboard = await getInputValues(page, ".exercise-name");
    assert.deepEqual(afterKeyboard.slice(0, 2), ["Bench", "Lat Pull Down"]);
    const focusedRowName = await page.evaluate(() => {
      const row = document.activeElement && document.activeElement.closest(".exercise-row");
      return row ? row.querySelector(".exercise-name").value : null;
    });
    assert.equal(focusedRowName, "Bench");
    assert.equal(await saveButton.isEnabled(), true);

    await saveButton.click();
    stored = await readStore(page, "wt.v1.programs");
    assert.deepEqual(
      stored[0].items.slice(0, 2).map((item) => item.n),
      ["Bench", "Lat Pull Down"]
    );
  });

  /* ---------------------------------------------------------------------
     4. Adding a program and the no-programs entry state
     --------------------------------------------------------------------- */

  await scenario("Add a new program from the list", async ({ page }) => {
    await page.getByRole("button", { name: "Add a new program" }).click();
    await page.waitForSelector(".screen-editor");
    assert.equal(await page.locator(".back-button").isVisible(), true);
    assert.equal(await page.locator(".editor-title").inputValue(), "My program");
    assert.equal(await page.locator(".exercise-row").count(), 0);
    const saveButton = page.locator(".editor-actions button").nth(0);
    const startButton = page.locator(".editor-actions button").nth(1);
    assert.equal(sanitize(await saveButton.textContent()), "Save program");
    assert.equal(await saveButton.isEnabled(), true);
    assert.equal(await startButton.isDisabled(), true);

    await page.locator(".editor-title").fill("Push");
    await page.getByRole("button", { name: "Add exercise", exact: true }).click();
    await page.locator(".exercise-name").fill("Overhead press");
    assert.equal(await startButton.isEnabled(), true);
    await saveButton.click();
    assert.equal(sanitize(await saveButton.textContent()), "Saved");

    await page.locator(".back-button").click();
    await page.waitForSelector(".screen-list");
    assert.equal(await page.locator(".program-card").count(), 3);
    assert.deepEqual(
      await page
        .locator(".program-card-title")
        .evaluateAll((elements) => elements.map((element) => element.textContent.trim())),
      ["Upper", "Lower", "Push"]
    );
  });

  await scenario("No saved programs opens the editor directly", async ({ page }) => {
    await page.evaluate(() => {
      localStorage.setItem("wt.v1.programs", "[]");
    });
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector(".screen-editor");
    await page.waitForFunction(() => location.hash === "#program");
    assert.equal(await page.locator(".back-button").isVisible(), false);
    assert.equal(await page.locator(".exercise-row").count(), 0);
    assert.equal(await page.locator(".editor-actions button").nth(1).isDisabled(), true);
  });

  /* ---------------------------------------------------------------------
     5. Starting workouts
     --------------------------------------------------------------------- */

  await scenario("Idle workout chooser starts a pill workout", async ({ page }) => {
    await openWorkoutIdle(page);
    assert.equal(
      sanitize(await page.locator(".idle-title").textContent()),
      "Choose program to start"
    );
    assert.equal(await page.locator(".idle-disc").isVisible(), true);
    assert.equal(await page.locator(".program-pill").count(), 2);
    assert.deepEqual(
      await page
        .locator(".program-pill")
        .evaluateAll((elements) => elements.map((element) => element.textContent.trim())),
      ["Upper", "Lower"]
    );
    assert.equal(await page.locator(".work-timer").count(), 0);
    assert.equal(await page.locator(".work-card").count(), 0);
    assert.equal(await page.locator(".break-switch").count(), 0);
    assert.equal(await page.locator(".work-bottom").count(), 0);

    await page.locator(".idle-disc").click();
    await page.waitForSelector(".screen-list");
    await page.goBack();
    await page.waitForSelector(".screen-work-idle");

    await page.getByRole("button", { name: "Start Upper workout" }).click();
    await page.waitForSelector(".screen-work-active");
    assert.equal(await page.evaluate(() => location.hash), "#work");
    assert.equal(sanitize(await page.locator(".work-exercise-name").textContent()), "Bench");
    assert.equal(sanitize(await page.locator(".work-timer").textContent()), "0:00");
    assert.equal(await page.locator(".set-box").count(), 3);
    assert.equal(await page.locator(".break-option.is-selected").textContent(), "120s");
    await page.locator(".work-menu-toggle").click();
    assert.equal(await page.locator(".work-top-actions button").count(), 3);
    assert.deepEqual(
      await page
        .locator(".work-top-actions button")
        .evaluateAll((elements) => elements.map((element) => element.getAttribute("aria-label"))),
      ["Edit program", "Open training calendar", "Open progress"]
    );
    const active = await readStore(page, "wt.v1.active");
    assert.equal(active.title, "Upper");
    assert.equal(active.exercises[0].n, "Bench");
    assert.equal(await readStore(page, "wt.v1.sessions"), null);
  });

  await scenario("Start workout from the editor without saving", async ({ page }) => {
    await openUpperEditor(page);
    await page.locator(".exercise-name").first().fill("Bench Press");
    await page.getByRole("button", { name: "Start workout" }).click();
    await page.waitForSelector(".screen-work-active");
    assert.equal(
      sanitize(await page.locator(".work-exercise-name").textContent()),
      "Bench Press"
    );
    const stored = await readStore(page, "wt.v1.programs");
    assert.equal(stored[0].items[0].n, "Bench");
    const active = await readStore(page, "wt.v1.active");
    assert.equal(active.exercises[0].n, "Bench Press");
  });

  /* ---------------------------------------------------------------------
     6. Set logging, weight, reps, swipe and reload persistence
     --------------------------------------------------------------------- */

  await scenario("Sets, weight, reps, swipe and reload persistence", async ({ page }) => {
    await startUpperFromList(page);
    await installVibrationSpy(page);

    const weightInput = page.locator(".weight-input");
    assert.equal(await weightInput.inputValue(), "67.5");
    assert.equal(await page.locator(".weight-unit").evaluate((e) => e.classList.contains("is-visible")), true);

    const repsInput = page.locator(".reps-input");
    assert.equal(await repsInput.inputValue(), "10");
    await page.getByLabel("Increase reps").click();
    assert.equal(await repsInput.inputValue(), "11");
    await page.getByLabel("Decrease reps").click();
    assert.equal(await repsInput.inputValue(), "10");
    await repsInput.fill("8");
    assert.equal(await repsInput.inputValue(), "8");

    await weightInput.fill("70");
    assert.equal(
      await page.locator(".weight-unit").evaluate((e) => e.classList.contains("is-visible")),
      true
    );
    let programs = await readStore(page, "wt.v1.programs");
    assert.equal(programs[0].items[0].w, 70);
    let active = await readStore(page, "wt.v1.active");
    assert.equal(active.exercises[0].w, 70);

    const firstSet = page.locator(".set-box").first();
    assert.equal(await firstSet.evaluate((e) => e.classList.contains("is-current")), true);
    await firstSet.click();
    assert.equal(await firstSet.evaluate((e) => e.classList.contains("is-done")), true);
    assert.equal(await firstSet.getAttribute("aria-pressed"), "true");
    assert.equal(sanitize(await page.locator(".set-log").first().textContent()), "8");
    const vibrations = await page.evaluate(() => window.__vibrations);
    assert.ok(vibrations.some((entry) => entry === 15 || (Array.isArray(entry) && entry[0] === 15)));

    active = await readStore(page, "wt.v1.active");
    assert.deepEqual(active.exercises[0].done[0].r, 8);
    assert.deepEqual(active.exercises[0].done[0].w, 70);
    assert.match(active.exercises[0].done[0].t, /^\d{2}:\d{2}$/);

    await firstSet.click();
    assert.equal(await firstSet.evaluate((e) => e.classList.contains("is-done")), false);
    active = await readStore(page, "wt.v1.active");
    assert.equal(active.exercises[0].done[0], null);
    await firstSet.click();

    await page.locator(".exercise-name, .work-exercise-name").first().dispatchEvent("pointerdown", {
      pointerId: 71,
      pointerType: "touch",
      clientX: 300,
      clientY: 160,
      bubbles: true
    });
    await page.locator(".work-exercise-name").dispatchEvent("pointerup", {
      pointerId: 71,
      pointerType: "touch",
      clientX: 160,
      clientY: 164,
      bubbles: true
    });
    await page.waitForFunction(
      () => document.querySelector(".work-exercise-name")?.textContent === "Lat Pull Down"
    );
    assert.equal(await page.locator(".work-exercise-name").textContent(), "Lat Pull Down");
    assert.equal(await page.locator(".reps-input").inputValue(), "10");
    assert.equal(await page.locator(".weight-input").inputValue(), "59");

    await page.getByLabel("Previous exercise").click();
    await page.waitForFunction(
      () => document.querySelector(".work-exercise-name")?.textContent === "Bench"
    );
    assert.equal(await page.locator(".set-box").first().evaluate((e) => e.classList.contains("is-done")), true);
    assert.equal(await page.locator(".reps-input").inputValue(), "8");

    active = await readStore(page, "wt.v1.active");
    assert.equal(active.currentIndex, 0);
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector(".screen-work-active");
    assert.equal(await page.locator(".work-exercise-name").textContent(), "Bench");
    assert.equal(await page.locator(".weight-input").inputValue(), "70");
    assert.equal(await page.locator(".reps-input").inputValue(), "8");
    assert.equal(await page.locator(".set-box").first().evaluate((e) => e.classList.contains("is-done")), true);
    assert.equal(sanitize(await page.locator(".set-log").first().textContent()), "8");
  });

  /* ---------------------------------------------------------------------
     7. Rest timer
     --------------------------------------------------------------------- */

  await scenario("Rest timer start, pause, resume, reset, presets and completion", async ({ page }) => {
    await startUpperFromList(page);
    await installVibrationSpy(page);
    await page.clock.install({ time: new Date("2026-11-19T16:00:00") });

    await page.locator(".break-option").nth(0).click();
    assert.equal(await page.locator(".break-option.is-selected").textContent(), "60s");
    assert.equal(sanitize(await page.locator(".work-timer").textContent()), "0:00");

    await page.locator(".dial").click();
    assert.equal(await page.evaluate(() => document.querySelector(".dial").classList.contains("is-running")), false);
    await page.clock.fastForward(300);
    assert.equal(await page.evaluate(() => document.querySelector(".dial").classList.contains("is-running")), true);
    await page.clock.fastForward(1100);
    assert.equal(sanitize(await page.locator(".work-timer").textContent()), "0:01");

    await page.locator(".dial").click();
    await page.clock.fastForward(300);
    assert.equal(await page.evaluate(() => document.querySelector(".dial").classList.contains("is-running")), false);
    const pausedValue = sanitize(await page.locator(".work-timer").textContent());
    await page.clock.fastForward(5000);
    assert.equal(sanitize(await page.locator(".work-timer").textContent()), pausedValue);

    await page.locator(".dial").click();
    await page.clock.fastForward(300);
    assert.equal(await page.evaluate(() => document.querySelector(".dial").classList.contains("is-running")), true);
    await page.clock.fastForward(900);
    assert.equal(sanitize(await page.locator(".work-timer").textContent()), "0:02");
    await page.locator(".dial").click();
    await page.clock.fastForward(300);

    await page.locator(".break-option").nth(2).click();
    assert.equal(await page.locator(".break-option.is-selected").textContent(), "180s");
    assert.equal(sanitize(await page.locator(".work-timer").textContent()), "0:00");
    assert.equal(await page.evaluate(() => document.querySelector(".dial").classList.contains("is-running")), false);

    await page.locator(".break-option").nth(0).click();
    await page.locator(".dial").click();
    await page.clock.fastForward(300);
    await page.clock.fastForward(61000);
    assert.equal(sanitize(await page.locator(".work-timer").textContent()), "1:00");
    assert.equal(await page.evaluate(() => document.querySelector(".dial").classList.contains("is-complete")), true);
    assert.equal(await page.evaluate(() => document.querySelector(".work-timer").classList.contains("is-complete")), true);
    await page.waitForTimeout(260);
    const timerColor = await page
      .locator(".work-timer")
      .evaluate((element) => getComputedStyle(element).color);
    assert.equal(timerColor, "rgb(34, 160, 107)");
    const vibrations = await page.evaluate(() => window.__vibrations);
    assert.ok(
      vibrations.some(
        (entry) => Array.isArray(entry) && entry.join(",") === "80,60,80"
      ),
      `Expected the break vibration, received ${JSON.stringify(vibrations)}`
    );

    await page.locator(".dial").click();
    await page.locator(".dial").click();
    await page.clock.fastForward(300);
    assert.equal(sanitize(await page.locator(".work-timer").textContent()), "0:00");
    assert.equal(await page.evaluate(() => document.querySelector(".dial").classList.contains("is-complete")), false);
  });

  /* ---------------------------------------------------------------------
     8. Finish workout, history and calendar
     --------------------------------------------------------------------- */

  await scenario("Finish workout saves a session and the calendar unfolds it", async ({ page }) => {
    await startUpperFromList(page);
    await page.locator(".reps-input").fill("8");
    await page.locator(".set-box").first().click();
    await page.locator(".reps-input").fill("7");
    await page.locator(".set-box").nth(1).click();

    for (let index = 0; index < 4; index += 1) {
      await page.locator(".next-button").click();
      await page.waitForSelector(".screen-work-active");
    }
    assert.equal(sanitize(await page.locator(".next-button").textContent()), "Finish workout");
    await page.locator(".next-button").click();
    await page.locator(".modal-card .btn-primary").click();
    await page.waitForSelector(".screen-calendar");
    assert.equal(await page.evaluate(() => location.hash), "#log");

    const sessions = await readStore(page, "wt.v1.sessions");
    assert.equal(Array.isArray(sessions), true);
    assert.equal(sessions.length, 1);
    const today = await localToday(page);
    assert.equal(sessions[0].date, today);
    assert.equal(sessions[0].title, "Upper");
    const benchSession = sessions[0].exercises.find((exercise) => exercise.n === "Bench");
    assert.equal(benchSession.sets.length, 2);
    assert.deepEqual(
      benchSession.sets.map((set) => [set.r, set.w]),
      [
        [8, 67.5],
        [7, 67.5]
      ]
    );
    assert.equal(await readStore(page, "wt.v1.active"), null);

    const todayCell = page.locator(".day.is-today");
    assert.equal(await todayCell.count(), 1);
    assert.equal(await todayCell.evaluate((element) => element.classList.contains("is-trained")), true);
    assert.equal(await todayCell.evaluate((element) => element.classList.contains("is-selected")), true);
    assert.equal(sanitize(await todayCell.locator(".day-mark").textContent()), "U");
    assert.equal(sanitize(await todayCell.locator(".day-number").textContent()), String(localDateParts().day));
    assert.equal(sanitize(await page.locator(".month-sub").textContent()), "1 trained day");

    assert.equal(await page.locator(".session-card").count(), 1);
    assert.equal(sanitize(await page.locator(".session-title").first().textContent()), "Upper");
    const sessionMeta = sanitize(await page.locator(".session-meta").first().textContent());
    assert.match(sessionMeta, /\b2 sets\b/);
    assert.match(sessionMeta, /\b[A-Z][a-z]{2} \d{1,2} [A-Z][a-z]{2}\b/);
    assert.equal(await page.locator(".session-body").first().isVisible(), false);
    const header = page.locator(".session-head").first();
    assert.equal(await header.getAttribute("aria-expanded"), "false");
    await header.click();
    assert.equal(await header.getAttribute("aria-expanded"), "true");
    assert.equal(await page.locator(".session-body").first().isVisible(), true);
    const bodyText = sanitize(await page.locator(".session-body").first().textContent());
    assert.match(bodyText, /Bench/);
    assert.match(bodyText, /67\.5 kg/);
    assert.match(bodyText, /8, 7 reps/);

    const untrained = page.locator(".day:not(.is-blank):not(.is-trained)").first();
    await untrained.click();
    await page.waitForTimeout(20);
    assert.match(
      sanitize(await page.locator(".empty-day").textContent()),
      /^Nothing logged on \d{1,2} [A-Z][a-z]+\.$/
    );
    assert.equal(await page.locator(".session-card").count(), 0);

    await page.locator(".back-button").click();
    await page.waitForSelector(".screen-work-idle");
  });

  await scenario("Finishing without a checked set saves nothing", async ({ page }) => {
    await startUpperFromList(page);
    for (let index = 0; index < 4; index += 1) {
      await page.locator(".next-button").click();
      await page.waitForSelector(".screen-work-active");
    }
    await page.locator(".next-button").click();
    await page.locator(".modal-card .btn-primary").click();
    await page.waitForSelector(".screen-calendar");
    assert.equal(await readStore(page, "wt.v1.sessions"), null);
    assert.equal(await readStore(page, "wt.v1.active"), null);
    assert.equal(sanitize(await page.locator(".month-sub").textContent()), "No training");
    assert.equal(await page.locator(".session-card").count(), 0);
  });

  await scenario("Edit program from an active workout and Back returns", async ({ page }) => {
    await startUpperFromList(page);
    await page.locator(".set-box").first().click();
    await clickIcon(page, "Edit program");
    await page.waitForSelector(".screen-editor");
    assert.equal(await page.evaluate(() => location.hash), "#program");
    assert.equal(sanitize(await page.locator(".editor-title").inputValue()), "Upper");
    await page.locator(".back-button").click();
    await page.waitForSelector(".screen-work-active");
    assert.equal(await page.evaluate(() => location.hash), "#work");
    assert.equal(
      await page.locator(".set-box").first().evaluate((element) => element.classList.contains("is-done")),
      true
    );
  });

  await scenario("Two sessions on one day show a plus marker and two cards", async ({ page }) => {
    await page.evaluate(() => {
      const pad = (value) => String(value).padStart(2, "0");
      const date = new Date();
      const today = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
      const sets = [{ r: 8, w: 67.5, t: "18:00" }];
      localStorage.setItem(
        "wt.v1.sessions",
        JSON.stringify([
          {
            id: "same-day-upper",
            date: today,
            title: "Upper",
            exercises: [{ n: "Bench", sets }]
          },
          {
            id: "same-day-lower",
            date: today,
            title: "Lower",
            exercises: [{ n: "Squat", sets: [{ r: 6, w: 80, t: "19:00" }] }]
          }
        ])
      );
      location.hash = "#log";
    });
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector(".screen-calendar");
    assert.equal(sanitize(await page.locator(".month-sub").textContent()), "1 trained day");
    assert.equal(sanitize(await page.locator(".day.is-today .day-mark").textContent()), "U+");
    assert.equal(await page.locator(".session-card").count(), 2);
    assert.deepEqual(
      await page
        .locator(".session-title")
        .evaluateAll((elements) => elements.map((element) => element.textContent.trim())),
      ["Upper", "Lower"]
    );
  });

  await scenario("Notes autosave per day, fold, focus and survive a reload", async ({ page }) => {
    const today = await localToday(page);
    await page.evaluate((dateString) => {
      localStorage.setItem(
        "wt.v1.sessions",
        JSON.stringify([
          {
            id: "notes-session",
            date: dateString,
            title: "Upper",
            exercises: [
              { n: "Bench", sets: [{ r: 8, w: 67.5, t: "18:00" }] }
            ]
          }
        ])
      );
      location.hash = "#log";
    }, today);
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector(".screen-calendar");

    assert.equal(await page.evaluate(() => localStorage.getItem("notes")), null);

    const card = page.locator(".note-card");
    const header = card.locator(".note-head");
    const body = card.locator(".note-body");
    const textarea = card.locator(".note-input");
    const written = card.locator(".note-written");
    assert.equal(await card.count(), 1);
    assert.equal(sanitize(await card.locator(".note-title").textContent()), "Notes");

    const months = [
      "January", "February", "March", "April", "May", "June", "July",
      "August", "September", "October", "November", "December"
    ];
    const dateParts = today.split("-").map(Number);
    const expectedDate = `${dateParts[2]} ${months[dateParts[1] - 1]}`;
    assert.equal(sanitize(await card.locator(".note-date").textContent()), expectedDate);

    const placement = await page.evaluate(() => {
      const list = document.querySelector(".session-list");
      const note = document.querySelector(".note-card");
      return {
        follows:
          (list.compareDocumentPosition(note) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0,
        noteTop: note.getBoundingClientRect().top,
        listBottom: list.getBoundingClientRect().bottom
      };
    });
    assert.equal(placement.follows, true);
    assert.ok(placement.noteTop >= placement.listBottom);

    assert.equal(await header.getAttribute("aria-expanded"), "false");
    assert.equal(await body.isVisible(), false);
    assert.equal(await written.count(), 1);
    assert.equal(await written.isVisible(), false);

    const inputMetrics = await textarea.evaluate((element) => {
      const style = getComputedStyle(element);
      return {
        minHeight: style.minHeight,
        resize: style.resize,
        fontSize: style.fontSize,
        borderRadius: style.borderRadius,
        background: style.backgroundColor,
        placeholder: element.getAttribute("placeholder")
      };
    });
    assert.equal(inputMetrics.minHeight, "96px");
    assert.equal(inputMetrics.resize, "none");
    assert.equal(inputMetrics.fontSize, "16px");
    assert.notEqual(inputMetrics.borderRadius, "0px");
    assert.notEqual(inputMetrics.background, "rgba(0, 0, 0, 0)");
    assert.equal(
      inputMetrics.placeholder,
      "How did you feel about your training today? Was it great?"
    );

    await header.click();
    assert.equal(await header.getAttribute("aria-expanded"), "true");
    assert.equal(await body.isVisible(), true);
    assert.equal(
      await page.evaluate(
        () => document.activeElement === document.querySelector(".note-input")
      ),
      true
    );

    await textarea.fill("Felt strong on bench today.");
    assert.deepEqual(await readStore(page, "notes"), {
      [today]: "Felt strong on bench today."
    });
    assert.equal(await written.isVisible(), true);
    assert.equal(sanitize(await written.textContent()), "Written");

    const oneLineHeight = await textarea.evaluate(
      (element) => element.getBoundingClientRect().height
    );
    await textarea.fill(`${"Felt good. ".repeat(30)}\nEnd of note.`);
    const grownHeight = await textarea.evaluate(
      (element) => element.getBoundingClientRect().height
    );
    assert.ok(grownHeight > oneLineHeight, "The note textarea should auto-grow");
    await textarea.fill("Felt strong on bench today.");

    await header.click();
    assert.equal(await header.getAttribute("aria-expanded"), "false");
    assert.equal(await body.isVisible(), false);
    assert.equal(await written.isVisible(), true);
    await header.click();
    assert.equal(await header.getAttribute("aria-expanded"), "true");
    assert.equal(await body.isVisible(), true);

    const untrained = page.locator(".day:not(.is-blank):not(.is-trained)").first();
    await untrained.click();
    await page.waitForTimeout(20);
    assert.equal(await card.count(), 1);
    assert.equal(await header.getAttribute("aria-expanded"), "false");
    assert.equal(await body.isVisible(), false);
    assert.equal(await written.isVisible(), false);
    assert.equal(await textarea.inputValue(), "");
    const otherDate = await card.getAttribute("data-date");
    assert.notEqual(otherDate, today);
    assert.notEqual(
      sanitize(await card.locator(".note-date").textContent()),
      expectedDate
    );

    await header.click();
    await textarea.fill("Easy session, good sleep.");
    const twoNotes = await readStore(page, "notes");
    assert.equal(Object.keys(twoNotes).length, 2);
    assert.equal(twoNotes[today], "Felt strong on bench today.");
    assert.equal(twoNotes[otherDate], "Easy session, good sleep.");

    await page.locator(".day.is-today").click();
    await page.waitForTimeout(20);
    assert.equal(await header.getAttribute("aria-expanded"), "false");
    assert.equal(await written.isVisible(), true);
    await header.click();
    assert.equal(await textarea.inputValue(), "Felt strong on bench today.");

    await page.getByLabel("Previous month").click();
    await page.waitForTimeout(20);
    assert.equal(await header.getAttribute("aria-expanded"), "false");
    assert.equal(await written.isVisible(), false);
    assert.equal(await textarea.inputValue(), "");
    await page.getByLabel("Next month").click();
    await page.waitForTimeout(20);
    assert.equal(await header.getAttribute("aria-expanded"), "false");
    assert.equal(await written.isVisible(), true);
    await header.click();
    assert.equal(await textarea.inputValue(), "Felt strong on bench today.");

    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector(".screen-calendar");
    assert.equal(await header.getAttribute("aria-expanded"), "false");
    assert.equal(await written.isVisible(), true);
    await header.click();
    assert.equal(await textarea.inputValue(), "Felt strong on bench today.");

    await textarea.fill("");
    assert.deepEqual(await readStore(page, "notes"), {
      [otherDate]: "Easy session, good sleep."
    });
    assert.equal(await written.isVisible(), false);

    await page.locator(".day:not(.is-blank):not(.is-trained)").first().click();
    await page.waitForTimeout(20);
    await header.click();
    assert.equal(await textarea.inputValue(), "Easy session, good sleep.");
    await textarea.fill("");
    assert.equal(await page.evaluate(() => localStorage.getItem("notes")), null);

    const sessions = await readStore(page, "wt.v1.sessions");
    assert.equal(sessions.length, 1);
    assert.equal(sessions[0].id, "notes-session");
  });

  /* ---------------------------------------------------------------------
     8b. Inline exercise editing
     --------------------------------------------------------------------- */

  await scenario("Calendar exercise rows edit weights inline and keep other sessions unchanged", async ({ page }) => {
    await openCalendar(page);
    await openCalendarSession(page, "10");

    const row = calendarExerciseRow(page, "Squat");
    assert.equal(await row.count(), 1);
    const rowMetrics = await row.evaluate((element) => {
      const style = getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      return {
        cursor: style.cursor,
        minHeight: style.minHeight,
        height: rect.height,
        hasPencil: Boolean(element.querySelector(".session-ex-edit svg"))
      };
    });
    assert.equal(rowMetrics.cursor, "pointer");
    assert.equal(rowMetrics.minHeight, "44px");
    assert.ok(rowMetrics.height >= 43.5);
    assert.equal(rowMetrics.hasPencil, true);

    await row.click();
    await page.waitForSelector(".exercise-editor");
    assert.equal(await page.locator(".exercise-editor").count(), 1);
    assert.equal(await page.locator(".exercise-edit-name").inputValue(), "Squat");
    assert.equal(await page.locator(".exercise-edit-weight").count(), 1);
    assert.equal(await page.locator(".exercise-edit-reps").count(), 1);
    assert.equal(
      sanitize(await page.locator(".exercise-edit-set-label").first().textContent()),
      "Set 1"
    );
    assert.deepEqual(
      await page
        .locator(".exercise-edit-unit")
        .evaluateAll((elements) => elements.map((element) => element.textContent)),
      ["kg", "reps"]
    );
    assert.equal(await page.locator(".exercise-edit-weight").first().inputValue(), "80");
    assert.equal(await page.locator(".exercise-edit-reps").first().inputValue(), "");
    assert.equal(
      await page
        .locator(".exercise-edit-name")
        .evaluate((element) => getComputedStyle(element).fontSize),
      "16px"
    );
    assert.equal(await row.getAttribute("aria-expanded"), "true");
    assert.equal(await page.evaluate(() => location.hash), "#log");
    assert.equal(
      await page.evaluate(
        () => document.activeElement === document.querySelector(".exercise-edit-name")
      ),
      true
    );

    await page.locator(".exercise-edit-weight").first().fill("82.5");
    await page.locator(".exercise-edit-name").press("Enter");
    await page.waitForFunction(() => !document.querySelector(".exercise-editor"));
    await page.waitForTimeout(40);
    assert.equal(await page.locator(".session-body").first().isVisible(), true);
    assert.match(
      sanitize(await page.locator(".session-body").first().textContent()),
      /82\.5 kg/
    );

    const stored = await readStore(page, "wt.v1.sessions");
    const byDate = new Map(stored.map((session) => [session.date, session]));
    const squatOn = (date) =>
      byDate.get(date).exercises.find((exercise) => exercise.n === "Squat");
    assert.deepEqual(squatOn("2026-11-10").sets, [
      { r: 0, w: 82.5, t: "00:00" }
    ]);
    assert.deepEqual(squatOn("2026-11-19").sets.map((set) => set.w), [75, 75, 75]);
    assert.deepEqual(squatOn("2026-11-14").sets.map((set) => set.w), [85, 85, 85]);
    assert.deepEqual(squatOn("2026-11-05").sets.map((set) => set.w), [35]);
    assert.equal(stored.length, 7);

    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector(".screen-calendar");
    await openCalendarSession(page, "10");
    assert.match(
      sanitize(await page.locator(".session-body").first().textContent()),
      /82\.5 kg/
    );
    await selectCalendarDay(page, "19");
    await page.locator(".session-head").first().click();
    assert.match(
      sanitize(await page.locator(".session-body").first().textContent()),
      /75 kg/
    );
  }, { importHistory: true });

  await scenario("Renaming an exercise updates all sessions, the program and Progress", async ({ page }) => {
    await openCalendar(page);
    await openCalendarSession(page, "10");

    await calendarExerciseRow(page, "Calve").click();
    await page.waitForSelector(".exercise-editor");
    assert.equal(await page.locator(".exercise-edit-name").inputValue(), "Calve");
    await page.locator(".exercise-edit-name").fill("Calves");
    await page.getByRole("button", { name: "Done", exact: true }).click();
    await page.waitForFunction(() => !document.querySelector(".exercise-editor"));
    await page.waitForTimeout(40);

    const sessions = await readStore(page, "wt.v1.sessions");
    assert.equal(
      sessions.some((session) =>
        session.exercises.some((exercise) => exercise.n === "Calve")
      ),
      false
    );
    assert.deepEqual(
      sessions
        .filter((session) =>
          session.exercises.some((exercise) => exercise.n === "Calves")
        )
        .map((session) => session.date),
      ["2026-11-05", "2026-11-10", "2026-11-14", "2026-11-19"]
    );
    const ten = sessions.find((session) => session.date === "2026-11-10");
    assert.deepEqual(
      ten.exercises.find((exercise) => exercise.n === "Calves").sets.map((set) => [set.w, set.r]),
      [[20, 0]]
    );

    const programs = await readStore(page, "wt.v1.programs");
    assert.deepEqual(
      programs[1].items.map((item) => item.n),
      ["Squat", "Leg curl", "Calves", "Abs", "Elevation (lombaire)"]
    );
    assert.equal(programs[0].items.some((item) => item.n === "Calve"), false);
    assert.equal(programs[0].items.some((item) => item.n === "Calves"), false);

    await page.locator(".back-button").click();
    await page.waitForSelector(".screen-list");
    await clickIcon(page, "Open progress");
    await page.waitForSelector(".screen-progress");
    let names = await page
      .locator(".progress-name")
      .evaluateAll((elements) => elements.map((element) => element.textContent));
    assert.equal(names.includes("Calves"), true);
    assert.equal(names.includes("Calve"), false);

    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector(".screen-progress");
    names = await page
      .locator(".progress-name")
      .evaluateAll((elements) => elements.map((element) => element.textContent));
    assert.equal(names.includes("Calves"), true);
    assert.equal(names.includes("Calve"), false);
  }, { importHistory: true });

  await scenario("Exercise editor validates names and edits body-weight rows cleanly", async ({ page }) => {
    await openCalendar(page);
    await openCalendarSession(page, "10");

    const calveRow = calendarExerciseRow(page, "Calve");
    const squatRow = calendarExerciseRow(page, "Squat");
    await calveRow.click();
    await page.waitForSelector(".exercise-editor");
    assert.equal(await page.locator(".exercise-editor").count(), 1);

    await squatRow.click();
    await page.waitForTimeout(20);
    assert.equal(await page.locator(".exercise-editor").count(), 1);
    assert.equal(await page.locator(".exercise-edit-name").inputValue(), "Squat");
    assert.equal(await calveRow.getAttribute("aria-expanded"), "false");
    assert.equal(await squatRow.getAttribute("aria-expanded"), "true");

    await page.locator(".exercise-edit-name").fill("");
    await page.getByRole("button", { name: "Done", exact: true }).click();
    assert.equal(await page.locator(".exercise-editor").count(), 1);
    assert.equal(await page.locator(".exercise-edit-error").isVisible(), true);
    assert.equal(
      sanitize(await page.locator(".exercise-edit-error").textContent()),
      "Name required"
    );

    await page.locator(".exercise-edit-name").fill("Calve");
    await page.getByRole("button", { name: "Done", exact: true }).click();
    assert.equal(await page.locator(".exercise-editor").count(), 1);
    assert.equal(await page.locator(".exercise-edit-error").isVisible(), true);
    assert.equal(
      sanitize(await page.locator(".exercise-edit-error").textContent()),
      "Name already used"
    );

    const sessions = await readStore(page, "wt.v1.sessions");
    const ten = sessions.find((session) => session.date === "2026-11-10");
    assert.equal(
      ten.exercises.find((exercise) => exercise.n === "Squat").sets[0].w,
      80
    );
    assert.equal(
      ten.exercises.some((exercise) => exercise.n === "Calve"),
      true
    );

    await page.locator(".exercise-edit-name").press("Escape");
    await page.waitForTimeout(20);
    assert.equal(await page.locator(".exercise-editor").count(), 0);
    assert.equal(await squatRow.getAttribute("aria-expanded"), "false");

    await selectCalendarDay(page, "5");
    await page.locator(".session-head").first().click();
    const absRow = calendarExerciseRow(page, "Abs");
    assert.match(sanitize(await absRow.textContent()), /Body weight/);
    await absRow.click();
    await page.waitForSelector(".exercise-editor");
    assert.equal(await page.locator(".exercise-edit-weight").count(), 1);
    assert.equal(await page.locator(".exercise-edit-reps").count(), 1);
    assert.equal(await page.locator(".exercise-edit-weight").inputValue(), "");
    assert.equal(await page.locator(".exercise-edit-reps").inputValue(), "");
    assert.equal(await page.locator(".exercise-edit-name").inputValue(), "Abs");
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    assert.equal(await page.locator(".exercise-editor").count(), 0);
  }, { importHistory: true });

  await scenario("Body-weight Bench rows can be given a weight and reps", async ({ page }) => {
    await page.evaluate(() => {
      const sessions = JSON.parse(localStorage.getItem("wt.v1.sessions"));
      const bench = sessions
        .find((session) => session.date === "2026-11-07")
        .exercises.find((exercise) => exercise.n === "Bench");
      bench.sets = [{ r: 0, w: 0, t: "00:00" }];
      localStorage.setItem("wt.v1.sessions", JSON.stringify(sessions));
      location.hash = "#log";
    });
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector(".screen-calendar");
    await openCalendarSession(page, "7");

    const row = calendarExerciseRow(page, "Bench");
    assert.equal(await row.count(), 1);
    assert.match(sanitize(await row.textContent()), /Body weight/);
    await row.click();
    await page.waitForSelector(".exercise-editor");
    assert.equal(await page.locator(".exercise-edit-weight").count(), 1);
    assert.equal(await page.locator(".exercise-edit-reps").count(), 1);
    assert.equal(await page.locator(".exercise-edit-weight").inputValue(), "");
    assert.equal(await page.locator(".exercise-edit-reps").inputValue(), "");

    await page.locator(".exercise-edit-weight").fill("92.5");
    await page.locator(".exercise-edit-reps").fill("6");
    await page.getByRole("button", { name: "Done", exact: true }).click();
    await page.waitForFunction(() => !document.querySelector(".exercise-editor"));
    await page.waitForTimeout(40);
    assert.equal(await page.locator(".session-body").first().isVisible(), true);
    const bodyText = sanitize(
      await page.locator(".session-body").first().textContent()
    );
    assert.match(bodyText, /92\.5 kg/);
    assert.match(bodyText, /6 reps/);

    let sessions = await readStore(page, "wt.v1.sessions");
    let bench = sessions
      .find((session) => session.date === "2026-11-07")
      .exercises.find((exercise) => exercise.n === "Bench");
    assert.deepEqual(bench.sets, [{ r: 6, w: 92.5, t: "00:00" }]);
    assert.deepEqual(
      sessions
        .find((session) => session.date === "2026-11-17")
        .exercises.find((exercise) => exercise.n === "Bench")
        .sets.map((set) => [set.w, set.r]),
      [
        [72.5, 8],
        [72.5, 6],
        [72.5, 6]
      ]
    );

    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector(".screen-calendar");
    await openCalendarSession(page, "7");
    assert.match(
      sanitize(await page.locator(".session-body").first().textContent()),
      /92\.5 kg/
    );
    assert.match(
      sanitize(await page.locator(".session-body").first().textContent()),
      /6 reps/
    );
  }, { importHistory: true });

  await scenario("Editing reps leaves the session weights unchanged", async ({ page }) => {
    await openCalendar(page);
    await openCalendarSession(page, "19");
    await calendarExerciseRow(page, "Squat").click();
    await page.waitForSelector(".exercise-editor");
    assert.deepEqual(
      await page
        .locator(".exercise-edit-weight")
        .evaluateAll((elements) => elements.map((element) => element.value)),
      ["75", "75", "75"]
    );
    assert.deepEqual(
      await page
        .locator(".exercise-edit-reps")
        .evaluateAll((elements) => elements.map((element) => element.value)),
      ["7", "6", "7"]
    );

    await page.locator(".exercise-edit-reps").first().fill("9");
    await page.getByRole("button", { name: "Done", exact: true }).click();
    await page.waitForFunction(() => !document.querySelector(".exercise-editor"));
    await page.waitForTimeout(40);
    assert.equal(await page.locator(".session-body").first().isVisible(), true);
    assert.match(
      sanitize(await page.locator(".session-body").first().textContent()),
      /9, 6, 7 reps/
    );

    const sessions = await readStore(page, "wt.v1.sessions");
    const squat = sessions
      .find((session) => session.date === "2026-11-19")
      .exercises.find((exercise) => exercise.n === "Squat");
    assert.deepEqual(
      squat.sets.map((set) => [set.w, set.r]),
      [
        [75, 9],
        [75, 6],
        [75, 7]
      ]
    );
    assert.deepEqual(
      sessions
        .find((session) => session.date === "2026-11-14")
        .exercises.find((exercise) => exercise.n === "Squat")
        .sets.map((set) => [set.w, set.r]),
      [
        [85, 6],
        [85, 6],
        [85, 6]
      ]
    );
  }, { importHistory: true });

  await scenario("Empty weight and reps are accepted and show body weight", async ({ page }) => {
    await openCalendar(page);
    await openCalendarSession(page, "5");
    await calendarExerciseRow(page, "Squat").click();
    await page.waitForSelector(".exercise-editor");
    assert.equal(await page.locator(".exercise-edit-weight").inputValue(), "35");
    assert.equal(await page.locator(".exercise-edit-reps").inputValue(), "2");
    await page.locator(".exercise-edit-weight").fill("");
    await page.locator(".exercise-edit-reps").fill("");
    await page.getByRole("button", { name: "Done", exact: true }).click();
    await page.waitForFunction(() => !document.querySelector(".exercise-editor"));
    await page.waitForTimeout(40);
    assert.equal(await page.locator(".session-body").first().isVisible(), true);
    assert.match(
      sanitize(await page.locator(".session-body").first().textContent()),
      /Body weight/
    );

    const sessions = await readStore(page, "wt.v1.sessions");
    const squat = sessions
      .find((session) => session.date === "2026-11-05")
      .exercises.find((exercise) => exercise.n === "Squat");
    assert.deepEqual(squat.sets, [{ r: 0, w: 0, t: "00:00" }]);
    assert.deepEqual(
      sessions
        .find((session) => session.date === "2026-11-19")
        .exercises.find((exercise) => exercise.n === "Squat")
        .sets.map((set) => set.w),
      [75, 75, 75]
    );
  }, { importHistory: true });

  await scenario("An exercise with no sets shows one empty set row and can be filled", async ({ page }) => {
    await page.evaluate(() => {
      const sessions = JSON.parse(localStorage.getItem("wt.v1.sessions"));
      const day5 = sessions.find(
        (session) => session.date === "2026-11-05"
      );
      day5.exercises.push({ n: "Face pull", sets: [] });
      localStorage.setItem("wt.v1.sessions", JSON.stringify(sessions));
      location.hash = "#log";
    });
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector(".screen-calendar");
    await openCalendarSession(page, "5");

    const row = calendarExerciseRow(page, "Face pull");
    assert.equal(await row.count(), 1);
    assert.match(sanitize(await row.textContent()), /Body weight/);
    await row.click();
    await page.waitForSelector(".exercise-editor");
    assert.equal(await page.locator(".exercise-edit-set").count(), 1);
    assert.equal(await page.locator(".exercise-edit-weight").count(), 1);
    assert.equal(await page.locator(".exercise-edit-reps").count(), 1);
    assert.equal(await page.locator(".exercise-edit-weight").inputValue(), "");
    assert.equal(await page.locator(".exercise-edit-reps").inputValue(), "");

    await page.locator(".exercise-edit-weight").fill("42.5");
    await page.locator(".exercise-edit-reps").fill("10");
    await page.getByRole("button", { name: "Done", exact: true }).click();
    await page.waitForFunction(() => !document.querySelector(".exercise-editor"));
    await page.waitForTimeout(40);
    assert.equal(await page.locator(".session-body").first().isVisible(), true);
    assert.match(
      sanitize(await page.locator(".session-body").first().textContent()),
      /42\.5 kg/
    );
    assert.match(
      sanitize(await page.locator(".session-body").first().textContent()),
      /10 reps/
    );

    const sessions = await readStore(page, "wt.v1.sessions");
    const facePull = sessions
      .find((session) => session.date === "2026-11-05")
      .exercises.find((exercise) => exercise.n === "Face pull");
    assert.deepEqual(facePull.sets, [{ r: 10, w: 42.5, t: "00:00" }]);
  }, { importHistory: true });

  await scenario("Progress exercise rows rename globally without weight inputs", async ({ page }) => {
    await clickIcon(page, "Open progress");
    await page.waitForSelector(".screen-progress");

    const row = progressExerciseRow(page, "Calve");
    assert.equal(await row.count(), 1);
    assert.equal(
      await row.evaluate((element) => getComputedStyle(element).cursor),
      "pointer"
    );
    await row.click();
    await page.waitForSelector(".exercise-editor");
    assert.equal(await page.locator(".exercise-editor").count(), 1);
    assert.equal(await page.locator(".exercise-edit-weight").count(), 0);
    assert.equal(await page.locator(".exercise-edit-reps").count(), 0);
    assert.equal(await page.locator(".exercise-editor input").count(), 1);
    assert.equal(await page.locator(".exercise-edit-name").inputValue(), "Calve");

    await page.locator(".exercise-edit-name").fill("Abs");
    await page.locator(".exercise-edit-name").press("Enter");
    assert.equal(await page.locator(".exercise-edit-error").isVisible(), true);
    assert.equal(
      sanitize(await page.locator(".exercise-edit-error").textContent()),
      "Name already used"
    );

    await page.locator(".exercise-edit-name").fill("Calves");
    await page.locator(".exercise-edit-name").press("Enter");
    await page.waitForFunction(() => !document.querySelector(".exercise-editor"));
    await page.waitForTimeout(40);
    assert.equal(await progressExerciseRow(page, "Calves").count(), 1);
    assert.equal(await progressExerciseRow(page, "Calve").count(), 0);

    const sessions = await readStore(page, "wt.v1.sessions");
    assert.equal(
      sessions.some((session) =>
        session.exercises.some((exercise) => exercise.n === "Calve")
      ),
      false
    );
    assert.equal(
      sessions.filter((session) =>
        session.exercises.some((exercise) => exercise.n === "Calves")
      ).length,
      4
    );
    const programs = await readStore(page, "wt.v1.programs");
    assert.equal(programs[1].items.some((item) => item.n === "Calves"), true);
    assert.equal(programs[1].items.some((item) => item.n === "Calve"), false);
  }, { importHistory: true });

  await scenario("The app shell and exercise editing work offline", async ({ page, context }) => {
    await page.evaluate(async () => {
      if (!("serviceWorker" in navigator)) return;
      await navigator.serviceWorker.ready;
    });
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector(".screen-list");
    await page.waitForFunction(
      () => navigator.serviceWorker && navigator.serviceWorker.controller !== null
    );
    await page.evaluate(async () => {
      try {
        await document.fonts.ready;
      } catch (error) {
        // System font fallbacks keep the app usable.
      }
    });

    await context.setOffline(true);
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector(".screen-list");
    await openCalendar(page);
    assert.equal(
      sanitize(await page.locator(".month-sub").textContent()),
      "7 trained days"
    );

    await openCalendarSession(page, "10");
    await calendarExerciseRow(page, "Squat").click();
    await page.waitForSelector(".exercise-editor");
    await page.locator(".exercise-edit-weight").first().fill("82.5");
    await page.locator(".exercise-edit-name").press("Enter");
    await page.waitForFunction(() => !document.querySelector(".exercise-editor"));
    await page.waitForTimeout(40);
    const stored = await readStore(page, "wt.v1.sessions");
    assert.equal(
      stored
        .find((session) => session.date === "2026-11-10")
        .exercises.find((exercise) => exercise.n === "Squat").sets[0].w,
      82.5
    );

    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector(".screen-calendar");
    await openCalendarSession(page, "10");
    assert.match(
      sanitize(await page.locator(".session-body").first().textContent()),
      /82\.5 kg/
    );
    await context.setOffline(false);
  }, { importHistory: true });

  /* ---------------------------------------------------------------------
     8c. Backup and merge
     --------------------------------------------------------------------- */

  await scenario("Backup export and merge keep both histories, stay idempotent and undo", async ({ page }) => {
    const datasetA = {
      sessions: [
        {
          id: "a-18",
          date: "2026-11-18",
          title: "Upper",
          exercises: [
            { n: "Bench", sets: [{ r: 8, w: 70, t: "09:00" }] }
          ]
        },
        {
          id: "a-20",
          date: "2026-11-20",
          title: "Lower",
          exercises: [
            { n: "Squat", sets: [{ r: 5, w: 80, t: "09:10" }] }
          ]
        }
      ],
      programs: [
        {
          id: "a-upper",
          title: "Upper",
          items: [
            { n: "Lat Pull Down", w: 59, sets: 3 },
            { n: "Bench", w: 70, sets: 3 }
          ]
        },
        {
          id: "a-legs",
          title: "Legs",
          items: [{ n: "Squat", w: 80, sets: 3 }]
        }
      ],
      notes: {
        "2026-11-18": "A new day note",
        "2026-11-20": "A shared note"
      }
    };
    const datasetB = {
      sessions: [
        {
          id: "b-19",
          date: "2026-11-19",
          title: "Upper",
          exercises: [
            { n: "Bench", sets: [{ r: 6, w: 72.5, t: "10:00" }] }
          ]
        },
        {
          id: "b-20",
          date: "2026-11-20",
          title: "Lower",
          exercises: [
            { n: "Squat", sets: [{ r: 6, w: 75, t: "10:10" }] }
          ]
        }
      ],
      programs: [
        {
          id: "b-upper",
          title: "Upper",
          items: [
            { n: "Squat", w: 60, sets: 3 },
            { n: "Bench", w: 72.5, sets: 3 }
          ]
        }
      ],
      notes: {
        "2026-11-20": "B shared note",
        "2026-11-21": "B only note"
      }
    };

    await seedBackupData(page, datasetA);
    await openBackupPage(page);
    assert.equal(
      await page
        .getByRole("button", { name: "Undo last merge", exact: true })
        .isDisabled(),
      true
    );
    await page.evaluate(() => {
      try {
        Object.defineProperty(navigator, "share", {
          configurable: true,
          value: undefined
        });
        Object.defineProperty(navigator, "canShare", {
          configurable: true,
          value: undefined
        });
      } catch (error) {
        // A missing share implementation falls back to a download.
      }
    });
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.getByRole("button", { name: "Export backup", exact: true }).click()
    ]);
    assert.match(
      download.suggestedFilename(),
      /^workout-backup-\d{4}-\d{2}-\d{2}\.json$/
    );
    const downloadPath = await download.path();
    assert.ok(downloadPath);
    const exportedText = fs.readFileSync(downloadPath, "utf8");
    const exported = JSON.parse(exportedText);
    assert.deepEqual(Object.keys(exported).sort(), [
      "data",
      "exportedAt",
      "format",
      "migrations",
      "version"
    ]);
    assert.equal(exported.format, "workout-tracker-backup");
    assert.equal(exported.version, 1);
    assert.ok(!Number.isNaN(Date.parse(exported.exportedAt)));
    assert.deepEqual(exported.migrations, {
      importV1: true,
      barFixV1: true
    });
    assert.deepEqual(exported.data.sessions, datasetA.sessions);
    assert.deepEqual(exported.data.programs, datasetA.programs);
    assert.deepEqual(exported.data.notes, datasetA.notes);
    assert.equal("cache" in exported, false);
    assert.equal("serviceWorker" in exported, false);

    await page.evaluate(() => {
      window.__sharedBackup = null;
      Object.defineProperty(navigator, "canShare", {
        configurable: true,
        value: (data) => Array.isArray(data.files) && data.files.length === 1
      });
      Object.defineProperty(navigator, "share", {
        configurable: true,
        value: async (data) => {
          window.__sharedBackup = {
            files: data.files.map((file) => ({
              name: file.name,
              type: file.type
            }))
          };
        }
      });
    });
    await page.getByRole("button", { name: "Export backup", exact: true }).click();
    await page.waitForFunction(() => window.__sharedBackup !== null);
    const shared = await page.evaluate(() => window.__sharedBackup);
    assert.equal(shared.files.length, 1);
    assert.match(
      shared.files[0].name,
      /^workout-backup-\d{4}-\d{2}-\d{2}\.json$/
    );
    assert.equal(shared.files[0].type, "application/json");

    await seedBackupData(page, datasetB);
    await openBackupPage(page);
    await uploadBackupFile(page, exportedText);
    await page.waitForSelector(".backup-preview .backup-card");
    let summary = sanitize(await page.locator(".backup-summary").textContent());
    assert.match(summary, /1 session will be added/);
    assert.match(summary, /0 identical sessions skipped/);
    assert.match(summary, /1 clash needs a decision/);
    assert.match(summary, /2 notes will be merged/);
    assert.match(summary, /1 program will be added/);
    assert.match(summary, /1 exercise will be appended/);
    const clashText = sanitize(await page.locator(".merge-clash").textContent());
    assert.match(clashText, /Friday 20 November 2026/);
    assert.match(clashText, /Lower: Squat \(75 kg × 6 reps\)/);
    assert.match(clashText, /Lower: Squat \(80 kg × 5 reps\)/);
    assert.equal(
      await page.locator('.merge-choice[aria-pressed="true"]').textContent(),
      "Keep this phone"
    );

    await page.getByRole("button", { name: "Keep both", exact: true }).click();
    await page.waitForFunction(
      () =>
        document
          .querySelector(".backup-summary")
          ?.textContent.includes("2 sessions will be added")
    );
    await page.getByRole("button", { name: "Apply merge", exact: true }).click();
    await page.waitForSelector(".backup-results .backup-card");
    assert.match(
      sanitize(await page.locator(".backup-results").textContent()),
      /Added 2 sessions, resolved 1 clashes, merged 2 notes, added 1 programs/
    );

    let stores = await readBackupStores(page);
    assert.deepEqual(
      stores.sessions.map((session) => session.date),
      ["2026-11-18", "2026-11-19", "2026-11-20", "2026-11-20"]
    );
    assert.equal(stores.sessions.length, 4);
    assert.equal(new Set(stores.sessions.map((session) => session.id)).size, 4);
    assert.deepEqual(
      stores.sessions
        .filter((session) => session.date === "2026-11-20")
        .map((session) => [
          session.title,
          session.exercises[0].n,
          session.exercises[0].sets[0].w
        ]),
      [
        ["Lower", "Squat", 75],
        ["Lower", "Squat", 80]
      ]
    );
    assert.equal(
      stores.notes["2026-11-20"],
      "B shared note\n\nA shared note"
    );
    assert.equal(stores.notes["2026-11-18"], "A new day note");
    assert.equal(stores.notes["2026-11-21"], "B only note");
    const upper = stores.programs.find((program) => program.title === "Upper");
    assert.deepEqual(
      upper.items.map((item) => item.n),
      ["Squat", "Bench", "Lat Pull Down"]
    );
    assert.equal(upper.id, "b-upper");
    assert.equal(
      stores.programs.some((program) => program.title === "Legs"),
      true
    );
    assert.ok(stores.snapshot);
    assert.equal(
      await page.evaluate(() => localStorage.getItem("importV1")),
      "1"
    );
    assert.equal(
      await page.evaluate(() => localStorage.getItem("barFixV1")),
      "1"
    );

    const afterMerge = await readBackupStores(page);
    await uploadBackupFile(page, exportedText);
    await page.waitForFunction(
      () =>
        document
          .querySelector(".backup-preview")
          ?.textContent.includes("Nothing new to merge")
    );
    assert.equal(
      await page.getByRole("button", { name: "Apply merge", exact: true }).count(),
      0
    );
    assert.deepEqual(await readBackupStores(page), afterMerge);

    await page.getByRole("button", { name: "Undo last merge", exact: true }).click();
    await page.waitForSelector(".backup-undo .backup-card");
    await page.getByRole("button", { name: "Restore backup", exact: true }).click();
    await page.waitForFunction(
      () =>
        document
          .querySelector(".backup-results")
          ?.textContent.includes("Last merge undone.")
    );
    stores = await readBackupStores(page);
    assert.deepEqual(stores.sessions, datasetB.sessions);
    assert.deepEqual(stores.programs, datasetB.programs);
    assert.deepEqual(stores.notes, datasetB.notes);
    assert.equal(stores.snapshot, null);
    assert.equal(
      await page
        .getByRole("button", { name: "Undo last merge", exact: true })
        .isDisabled(),
      true
    );
  });

  await scenario("Backup clash choices keep this phone, imported or both", async ({ page }) => {
    const local = {
      sessions: [
        {
          id: "local-1",
          date: "2026-12-01",
          title: "Local",
          exercises: [
            { n: "Bench", sets: [{ r: 8, w: 70, t: "10:00" }] }
          ]
        }
      ],
      programs: [
        {
          id: "local-p",
          title: "P",
          items: [{ n: "Bench", w: 70, sets: 3 }]
        }
      ],
      notes: {}
    };
    const incoming = {
      sessions: [
        {
          id: "imp-1",
          date: "2026-12-01",
          title: "Imported",
          exercises: [
            { n: "Squat", sets: [{ r: 5, w: 80, t: "11:00" }] }
          ]
        }
      ],
      programs: [
        {
          id: "imp-p",
          title: "P",
          items: [{ n: "Squat", w: 80, sets: 3 }]
        }
      ],
      notes: {}
    };
    const file = makeBackupPayload(incoming);

    await seedBackupData(page, local);
    await openBackupPage(page);
    await uploadBackupFile(page, file);
    await page.waitForSelector(".backup-preview .backup-card");
    assert.equal(
      await page.locator('.merge-choice[aria-pressed="true"]').textContent(),
      "Keep this phone"
    );
    await page.getByRole("button", { name: "Apply merge", exact: true }).click();
    await page.waitForSelector(".backup-results .backup-card");
    let stores = await readBackupStores(page);
    assert.equal(stores.sessions.length, 1);
    assert.equal(stores.sessions[0].title, "Local");

    await seedBackupData(page, local);
    await openBackupPage(page);
    await uploadBackupFile(page, file);
    await page.waitForSelector(".backup-preview .backup-card");
    await page.getByRole("button", { name: "Keep imported", exact: true }).click();
    await page.waitForTimeout(30);
    await page.getByRole("button", { name: "Apply merge", exact: true }).click();
    await page.waitForSelector(".backup-results .backup-card");
    stores = await readBackupStores(page);
    assert.equal(stores.sessions.length, 1);
    assert.equal(stores.sessions[0].title, "Imported");
    assert.equal(stores.sessions[0].id, "imp-1");

    await seedBackupData(page, local);
    await openBackupPage(page);
    await uploadBackupFile(page, file);
    await page.waitForSelector(".backup-preview .backup-card");
    await page.getByRole("button", { name: "Keep both", exact: true }).click();
    await page.waitForTimeout(30);
    await page.getByRole("button", { name: "Apply merge", exact: true }).click();
    await page.waitForSelector(".backup-results .backup-card");
    stores = await readBackupStores(page);
    assert.equal(stores.sessions.length, 2);
    assert.deepEqual(
      stores.sessions.map((session) => session.title).sort(),
      ["Imported", "Local"]
    );
  });

  await scenario("Backup mapping, migration safety and corrupt files", async ({ page }) => {
    const local = {
      sessions: [
        {
          id: "local-calves",
          date: "2026-11-19",
          title: "Lower",
          exercises: [
            { n: "Calves", sets: [{ r: 8, w: 20, t: "10:00" }] }
          ]
        }
      ],
      programs: [
        {
          id: "local-lower",
          title: "Lower",
          items: [{ n: "Calves", w: 20, sets: 3 }]
        }
      ],
      notes: {}
    };
    const incoming = {
      sessions: [
        {
          id: "imp-calve",
          date: "2026-11-21",
          title: "Lower",
          exercises: [
            { n: "Calve", sets: [{ r: 9, w: 25, t: "11:00" }] }
          ]
        }
      ],
      programs: [
        {
          id: "imp-lower",
          title: "Lower",
          items: [{ n: "Calve", w: 25, sets: 3 }]
        }
      ],
      notes: {}
    };

    await seedBackupData(page, local);
    await openBackupPage(page);
    await uploadBackupFile(page, makeBackupPayload(incoming));
    await page.waitForSelector(".merge-mapping-row");
    const mappingSelect = page.getByLabel("Mapping for Calve");
    assert.equal(await mappingSelect.inputValue(), "");
    assert.deepEqual(
      await mappingSelect
        .locator("option")
        .evaluateAll((options) => options.map((option) => option.textContent)),
      ["Keep as is", "Map to Calves"]
    );
    await mappingSelect.selectOption("Calves");
    assert.equal(await mappingSelect.inputValue(), "Calves");
    await page.waitForTimeout(50);
    await page.getByRole("button", { name: "Apply merge", exact: true }).click();
    await page.waitForSelector(".backup-results .backup-card");
    let stores = await readBackupStores(page);
    assert.equal(stores.sessions.length, 2);
    assert.equal(
      stores.sessions.some((session) =>
        session.exercises.some((exercise) => exercise.n === "Calve")
      ),
      false
    );
    assert.equal(
      stores.sessions.some((session) =>
        session.exercises.some((exercise) => exercise.n === "Calves")
      ),
      true
    );
    assert.deepEqual(
      stores.programs.find((program) => program.title === "Lower").items.map(
        (item) => item.n
      ),
      ["Calves"]
    );

    await seedBackupData(page, local);
    await openBackupPage(page);
    const before = await readBackupStores(page);
    await uploadBackupFile(
      page,
      makeBackupPayload({
        sessions: incoming.sessions,
        programs: incoming.programs,
        notes: incoming.notes,
        importV1: false
      })
    );
    await page.waitForFunction(
      () =>
        document
          .querySelector(".backup-message.is-error")
          ?.textContent.includes(
            "Update the app on the other phone, open it once, then export again."
          )
    );
    assert.equal(await page.locator(".backup-preview .backup-card").count(), 0);
    assert.deepEqual(await readBackupStores(page), before);

    await uploadBackupFile(
      page,
      makeBackupPayload({
        sessions: incoming.sessions,
        programs: incoming.programs,
        notes: incoming.notes,
        barFixV1: false
      })
    );
    await page.waitForFunction(
      () =>
        document
          .querySelector(".backup-message.is-error")
          ?.textContent.includes(
            "Update the app on the other phone, open it once, then export again."
          )
    );
    assert.equal(await page.locator(".backup-preview .backup-card").count(), 0);
    assert.deepEqual(await readBackupStores(page), before);

    await uploadBackupFile(page, Buffer.from("{not valid json"));
    await page.waitForFunction(
      () =>
        document
          .querySelector(".backup-message.is-error")
          ?.textContent.includes("not valid JSON")
    );
    assert.equal(await page.locator(".backup-preview .backup-card").count(), 0);
    assert.deepEqual(await readBackupStores(page), before);

    await uploadBackupFile(page, {
      format: "something-else",
      version: 1,
      data: { sessions: [], programs: [], notes: {} },
      migrations: { importV1: true, barFixV1: true }
    });
    await page.waitForFunction(
      () =>
        document
          .querySelector(".backup-message.is-error")
          ?.textContent.includes("not a Workout Tracker backup")
    );
    assert.equal(await page.locator(".backup-preview .backup-card").count(), 0);
    assert.deepEqual(await readBackupStores(page), before);

    await uploadBackupFile(page, Buffer.alloc(5 * 1024 * 1024 + 1, 32));
    await page.waitForFunction(
      () =>
        document
          .querySelector(".backup-message.is-error")
          ?.textContent.includes("too large")
    );
    assert.equal(await page.locator(".backup-preview .backup-card").count(), 0);
    assert.deepEqual(await readBackupStores(page), before);
    assert.equal(before.snapshot, null);
  });

  await scenario("Backup import clamps overlong strings", async ({ page }) => {
    const local = {
      sessions: [],
      programs: [
        {
          id: "local-home",
          title: "Home",
          items: [{ n: "Bench", w: 70, sets: 3 }]
        }
      ],
      notes: {}
    };
    const incoming = {
      sessions: [
        {
          id: "imp-long",
          date: "2026-12-02",
          title: "T".repeat(200),
          exercises: [
            {
              n: "E".repeat(200),
              sets: [{ r: 8, w: 70, t: "10:00" }]
            }
          ]
        }
      ],
      programs: [
        {
          id: "imp-long-program",
          title: "P".repeat(200),
          items: [{ n: "N".repeat(200), w: 70, sets: 3 }]
        }
      ],
      notes: { "2026-12-02": "Z".repeat(120000) }
    };

    await seedBackupData(page, local);
    await openBackupPage(page);
    await uploadBackupFile(page, makeBackupPayload(incoming));
    await page.waitForSelector(".backup-preview .backup-card");
    await page.getByRole("button", { name: "Apply merge", exact: true }).click();
    await page.waitForSelector(".backup-results .backup-card");

    const stores = await readBackupStores(page);
    const session = stores.sessions.find(
      (candidate) => candidate.date === "2026-12-02"
    );
    assert.equal(session.title.length, 80);
    assert.equal(session.exercises[0].n.length, 80);
    assert.equal(stores.notes["2026-12-02"].length, 100000);
    const program = stores.programs.find(
      (candidate) => candidate.id === "imp-long-program"
    );
    assert.equal(program.title.length, 80);
    assert.equal(program.items[0].n.length, 80);
  });

  await scenario("Screen Wake Lock is requested while active and released", async ({ page }) => {
    await startUpperFromList(page);
    await page.addInitScript(() => {
      window.__wake = { requests: 0, releases: 0, failed: null };
      try {
        Object.defineProperty(navigator, "wakeLock", {
          configurable: true,
          value: {
            request: async () => {
              window.__wake.requests += 1;
              return {
                addEventListener() {},
                release: async () => {
                  window.__wake.releases += 1;
                }
              };
            }
          }
        });
      } catch (error) {
        window.__wake.failed = String(error);
      }
    });
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector(".screen-work-active");
    await page.waitForFunction(
      () => window.__wake && (window.__wake.requests > 0 || window.__wake.failed)
    );
    const wake = await page.evaluate(() => window.__wake);
    assert.equal(wake.failed, null);
    assert.ok(wake.requests >= 1);
    await clickIcon(page, "Open training calendar");
    await page.waitForSelector(".screen-calendar");
    await page.waitForFunction(() => window.__wake.releases >= 1);
    assert.ok((await page.evaluate(() => window.__wake.releases)) >= 1);
  });

  await scenario("An unfinished workout counts as today on the calendar", async ({ page }) => {
    await startUpperFromList(page);
    await page.locator(".set-box").first().click();
    await clickIcon(page, "Open training calendar");
    await page.waitForSelector(".screen-calendar");

    const todayCell = page.locator(".day.is-today");
    assert.equal(await todayCell.evaluate((element) => element.classList.contains("is-trained")), true);
    assert.equal(await todayCell.evaluate((element) => element.classList.contains("is-selected")), true);
    assert.equal(sanitize(await page.locator(".month-sub").textContent()), "1 trained day");
    assert.equal(
      sanitize(await page.locator(".session-status").textContent()),
      "Today, in progress"
    );
    assert.equal(await page.locator(".session-card").count(), 1);
    assert.equal(await page.locator(".session-body").first().isVisible(), false);
    assert.match(
      sanitize(await page.locator(".session-meta").textContent()),
      /1 set/
    );

    await page.locator(".back-button").click();
    await page.waitForSelector(".screen-work-active");
    assert.equal(await page.evaluate(() => location.hash), "#work");
    assert.equal(await page.locator(".work-exercise-name").textContent(), "Bench");
    assert.equal(
      await page.locator(".set-box").first().evaluate((element) => element.classList.contains("is-done")),
      true
    );
  });

  /* ---------------------------------------------------------------------
     9. Progress
     --------------------------------------------------------------------- */

  await scenario("Progress requires two sessions and draws sparklines and deltas", async ({ page }) => {
    await clickIcon(page, "Open progress");
    await page.waitForSelector(".screen-progress");
    assert.equal(
      sanitize(await page.locator(".progress-hint").textContent()),
      "Log at least two sessions to see progress."
    );
    assert.equal(await page.locator(".progress-row").count(), 0);

    await page.evaluate(() => {
      const sessions = [
        {
          id: "fixture-session-1",
          date: "2026-11-17",
          title: "Upper",
          exercises: [
            {
              n: "Bench",
              sets: [
                { r: 8, w: 67.5, t: "18:10" },
                { r: 7, w: 67.5, t: "18:15" }
              ]
            },
            {
              n: "Lat Pull Down",
              sets: [{ r: 10, w: 59, t: "18:20" }]
            },
            {
              n: "Abs",
              sets: [
                { r: 20, w: 0, t: "18:25" },
                { r: 16, w: 0, t: "18:28" }
              ]
            },
            {
              n: "Squat",
              sets: [{ r: 8, w: 80, t: "18:35" }]
            },
            {
              n: "Triceps cable",
              sets: [{ r: 12, w: 27, t: "18:42" }]
            }
          ]
        },
        {
          id: "fixture-session-2",
          date: "2026-11-19",
          title: "Upper",
          exercises: [
            {
              n: "Bench",
              sets: [{ r: 8, w: 70, t: "19:02" }]
            },
            {
              n: "Lat Pull Down",
              sets: [{ r: 11, w: 59, t: "19:07" }]
            },
            {
              n: "Abs",
              sets: [
                { r: 22, w: 0, t: "19:12" },
                { r: 20, w: 0, t: "19:15" }
              ]
            },
            {
              n: "Squat",
              sets: [{ r: 6, w: 75, t: "19:20" }]
            }
          ]
        }
      ];
      localStorage.setItem("wt.v1.sessions", JSON.stringify(sessions));
    });
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector(".screen-progress");

    assert.equal(await page.locator(".progress-title").textContent(), "Progress");
    const names = await page
      .locator(".progress-name")
      .evaluateAll((elements) => elements.map((element) => element.textContent.trim()));
    assert.deepEqual(names, ["Bench", "Lat Pull Down", "Abs", "Squat"]);
    assert.equal(await page.locator(".progress-row").count(), 4);
    assert.equal(await page.locator(".sparkline polyline").count(), 4);
    assert.equal(await page.locator(".sparkline circle").count(), 4);

    const latest = await page
      .locator(".progress-latest")
      .evaluateAll((elements) =>
        elements.map((element) => ({
          value: element.childNodes[0].textContent.trim(),
          unit: element.querySelector(".progress-latest-unit").textContent.trim()
        }))
      );
    assert.deepEqual(latest, [
      { value: "70", unit: "kg" },
      { value: "59", unit: "kg" },
      { value: "42", unit: "reps" },
      { value: "75", unit: "kg" }
    ]);

    const deltas = await page
      .locator(".progress-delta")
      .evaluateAll((elements) =>
        elements.map((element) => ({
          text: element.textContent.trim(),
          positive: element.classList.contains("is-positive")
        }))
      );
    assert.deepEqual(deltas, [
      { text: "+2.5", positive: true },
      { text: "0", positive: false },
      { text: "+6", positive: true },
      { text: "-5", positive: false }
    ]);

    const firstSparklinePoints = await page
      .locator(".sparkline polyline")
      .first()
      .getAttribute("points");
    assert.match(firstSparklinePoints, /^\d/);
    assert.equal(await page.locator(".progress-hint").count(), 0);
  });

  /* ---------------------------------------------------------------------
     10. Illustrations
     --------------------------------------------------------------------- */

  await scenario("Exercise illustrations map by keyword and share one style", async ({ page }) => {
    const expected = [
      ["Bench Press", "bench"],
      ["Pull-up", "pullup"],
      ["Push-up", "pushup"],
      ["Lat Pull Down", "latpull"],
      ["Lateral raise", "lateralraise"],
      ["Biceps curl", "bicepscur"],
      ["Triceps cable", "triceps"],
      ["Squat", "squat"],
      ["Leg curl", "legcurl"],
      ["Calve", "calfraise"],
      ["Abs", "abs"],
      ["Elevation (lombaire)", "backextension"],
      ["Mystery move", "generic"]
    ];
    await page.evaluate((names) => {
      const pad = (value) => String(value).padStart(2, "0");
      const date = new Date();
      const today = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
      localStorage.setItem(
        "wt.v1.active",
        JSON.stringify({
          id: "illustration-check",
          programId: null,
          title: "Illustrations",
          date: today,
          currentIndex: 0,
          reps: 10,
          break: 120,
          timer: null,
          exercises: names.map((name, index) => ({
            n: name,
            w: 0,
            sets: 1,
            done: [null],
            reps: 10,
            sourceIndex: index
          }))
        })
      );
      location.hash = "#work";
    }, expected.map(([name]) => name));
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector(".screen-work-active");

    const seen = [];
    for (let index = 0; index < expected.length; index += 1) {
      const [expectedName, expectedKey] = expected[index];
      await page.waitForFunction(
        (name) => document.querySelector(".work-exercise-name")?.textContent === name,
        expectedName
      );
      const key = await page.locator(".exercise-art").getAttribute("data-illustration");
      assert.equal(key, expectedKey);
      const style = await page.locator(".exercise-art svg").evaluate((svg) => {
        const group = svg.querySelector("g");
        return {
          viewBox: svg.getAttribute("viewBox"),
          ariaHidden: svg.getAttribute("aria-hidden"),
          rootFill: svg.getAttribute("fill"),
          stroke: group.getAttribute("stroke"),
          strokeWidth: group.getAttribute("stroke-width"),
          linecap: group.getAttribute("stroke-linecap"),
          linejoin: group.getAttribute("stroke-linejoin"),
          fills: Array.from(new Set(
            Array.from(svg.querySelectorAll("[fill]")).map((element) =>
              element.getAttribute("fill")
            )
          )).sort(),
          heads: svg.querySelectorAll('circle[fill="var(--card)"]').length,
          torsos: svg.querySelectorAll('path[fill="var(--track)"]').length
        };
      });
      assert.deepEqual(style, {
        viewBox: "0 0 120 120",
        ariaHidden: "true",
        rootFill: "none",
        stroke: "var(--acc)",
        strokeWidth: "6",
        linecap: "round",
        linejoin: "round",
        fills: ["var(--card)", "var(--track)"],
        heads: 1,
        torsos: 1
      });
      seen.push(key);
      if (index < expected.length - 1) {
        await page.locator(".next-button").click();
      }
    }
    assert.deepEqual(seen, expected.map(([, key]) => key));
  });

  /* ---------------------------------------------------------------------
     11. 360 x 740 layout checks
     --------------------------------------------------------------------- */

  await scenario(
    "No horizontal scroll and a one-line workout top bar at 360x740",
    async ({ page }) => {
      async function assertNoHorizontalOverflow(label) {
        const metrics = await page.evaluate(() => ({
          html: document.documentElement.scrollWidth,
          body: document.body.scrollWidth,
          viewport: window.innerWidth
        }));
        assert.ok(
          metrics.html <= metrics.viewport && metrics.body <= metrics.viewport,
          `${label} overflows horizontally: ${JSON.stringify(metrics)}`
        );
      }

      await assertNoHorizontalOverflow("program list");
      await openUpperEditor(page);
      await assertNoHorizontalOverflow("program editor");
      await page.locator(".back-button").click();
      await page.waitForSelector(".screen-list");

      await openWorkoutIdle(page);
      await assertNoHorizontalOverflow("workout idle");
      await page.getByRole("button", { name: "Start Upper workout" }).click();
      await page.waitForSelector(".screen-work-active");
      await assertNoHorizontalOverflow("workout active");

      const layout = await page.evaluate(() => {
        const bar = document.querySelector(".work-topbar");
        const barRect = bar.getBoundingClientRect();
        const controls = Array.from(bar.querySelectorAll("button")).filter((button) => button.offsetParent !== null).map((button) => {
          const rect = button.getBoundingClientRect();
          return {
            top: Math.round(rect.top),
            height: Math.round(rect.height),
            width: Math.round(rect.width),
            label: button.getAttribute("aria-label") || button.textContent.trim()
          };
        });
        const setBoxes = Array.from(document.querySelectorAll(".set-box")).map((box) => {
          const rect = box.getBoundingClientRect();
          return { width: rect.width, height: rect.height };
        });
        return {
          barWidth: barRect.width,
          barHeight: barRect.height,
          barScrollWidth: bar.scrollWidth,
          barClientWidth: bar.clientWidth,
          flexWrap: getComputedStyle(bar).flexWrap,
          controls,
          setBoxes
        };
      });
      assert.equal(layout.flexWrap, "nowrap");
      assert.equal(new Set(layout.controls.map((control) => control.top)).size, 1);
      assert.ok(layout.barHeight <= 52, `Top bar is too tall: ${layout.barHeight}`);
      assert.ok(layout.barScrollWidth <= layout.barClientWidth + 1);
      layout.controls.forEach((control) => {
        assert.ok(control.height >= 44, `${control.label} touch height is ${control.height}`);
        assert.ok(control.width >= 44, `${control.label} touch width is ${control.width}`);
      });
      layout.setBoxes.forEach((box) => {
        assert.ok(box.width >= 43.5, `Set box width is ${box.width}`);
        assert.ok(box.height >= 43.5, `Set box height is ${box.height}`);
      });

      await clickIcon(page, "Open training calendar");
      await page.waitForSelector(".screen-calendar");
      await assertNoHorizontalOverflow("calendar");
      const calendarMetrics = await page.evaluate(() => {
        const days = Array.from(document.querySelectorAll(".day:not(.is-blank)")).map((day) => {
          const rect = day.getBoundingClientRect();
          return { width: rect.width, height: rect.height };
        });
        return {
          viewport: window.innerWidth,
          scrollWidth: document.documentElement.scrollWidth,
          days
        };
      });
      assert.ok(calendarMetrics.scrollWidth <= calendarMetrics.viewport);
      calendarMetrics.days.forEach((day) => {
        assert.ok(day.width >= 43.5, `Calendar cell width is ${day.width}`);
        assert.ok(day.height >= 43.5, `Calendar cell height is ${day.height}`);
      });

      await page.locator(".back-button").click();
      await page.waitForSelector(".screen-work-active");
      await clickIcon(page, "Open progress");
      await page.waitForSelector(".screen-progress");
      await assertNoHorizontalOverflow("progress");
    },
    { viewport: { width: 360, height: 740 } }
  );

  await scenario(
    "Six sets fit at 360 px with 44 px targets",
    async ({ page }) => {
      await page.evaluate(() => {
        const programs = JSON.parse(localStorage.getItem("wt.v1.programs"));
        programs[0].items[0].sets = 6;
        localStorage.setItem("wt.v1.programs", JSON.stringify(programs));
      });
      await page.reload({ waitUntil: "domcontentloaded" });
      await startUpperFromList(page);
      assert.equal(await page.locator(".set-box").count(), 6);
      const metrics = await page.evaluate(() => ({
        viewport: innerWidth,
        scrollWidth: document.documentElement.scrollWidth,
        boxes: Array.from(document.querySelectorAll(".set-box")).map((box) => {
          const rect = box.getBoundingClientRect();
          return { width: rect.width, height: rect.height };
        })
      }));
      assert.ok(metrics.scrollWidth <= metrics.viewport);
      metrics.boxes.forEach((box) => {
        assert.ok(box.width >= 43.5, `Set width ${box.width}`);
        assert.ok(box.height >= 43.5, `Set height ${box.height}`);
      });
    },
    { viewport: { width: 360, height: 740 } }
  );

  await scenario(
    "App, assets and service worker work from a GitHub Pages sub-path",
    async ({ page, baseUrl }) => {
      assert.equal(await page.evaluate(() => location.pathname), "/workout/");
      assert.equal(await page.locator(".program-card").count(), 2);
      assert.equal(
        await page.locator('link[rel="manifest"]').getAttribute("href"),
        "./manifest.webmanifest"
      );
      const resolvedManifest = await page.evaluate(() => {
        const link = document.querySelector('link[rel="manifest"]');
        return link ? link.href : null;
      });
      assert.equal(resolvedManifest, `${baseUrl}/workout/manifest.webmanifest`);
      const manifestResponse = await page.request.get(resolvedManifest);
      assert.equal(manifestResponse.status(), 200);
      const manifest = await manifestResponse.json();
      assert.equal(manifest.start_url, "./");
      assert.equal(manifest.scope, "./");

      const serviceWorker = await page.evaluate(async () => {
        if (!("serviceWorker" in navigator)) return null;
        const registration = await Promise.race([
          navigator.serviceWorker.ready,
          new Promise((resolve) => setTimeout(() => resolve(null), 10000))
        ]);
        if (!registration) return null;
        return {
          scope: registration.scope,
          scriptUrl: registration.active ? registration.active.scriptURL : null
        };
      });
      assert.ok(serviceWorker, "Service worker should register under a sub-path");
      assert.ok(serviceWorker.scope.endsWith("/workout/"));
      assert.ok(serviceWorker.scriptUrl.endsWith("/workout/sw.js"));

      await page.getByLabel("Open workout", { exact: true }).click();
      await page.waitForSelector(".screen-work-idle");
      await page.getByRole("button", { name: "Start Upper workout" }).click();
      await page.waitForSelector(".screen-work-active");
      await page.reload({ waitUntil: "domcontentloaded" });
      await page.waitForSelector(".screen-work-active");
      assert.equal(await page.locator(".work-exercise-name").textContent(), "Bench");
    },
    { startPath: "/workout/" }
  );

  /* ---------------------------------------------------------------------
     11. PWA shell and static safety checks
     --------------------------------------------------------------------- */

  await scenario("The version stays on screen on any phone size", async ({ page }) => {
    await page.evaluate(() => {
      const programs = Array.from({ length: 12 }, (_, index) => ({ id: `p${index}`, title: `Program ${index}`, items: [] }));
      localStorage.setItem("wt.v1.programs", JSON.stringify(programs));
    });
    await page.reload();
    await page.waitForTimeout(400); // let the screen entrance animation finish
    for (const [width, height] of [[320, 480], [360, 640], [390, 844], [430, 932], [740, 360]]) {
      await page.setViewportSize({ width, height });
      for (const open of [false, true]) {
        const box = await page.locator(".version-toggle").boundingBox();
        assert.ok(box.y >= 0 && box.y + box.height <= height, `${width}x${height} open=${open}`);
        assert.equal(await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight), true);
        await page.locator(".version-toggle").click();
      }
    }
  });

  await scenario("The missing 24 Nov lower day is imported once, then days accept programs", async ({ page }) => {
    const sessions = await readStore(page, "wt.v1.sessions");
    const lower = sessions.find((entry) => entry.date === "2026-11-24");
    assert.equal(lower.title, "Lower");
    assert.equal(lower.exercises[0].sets[0].w, 75);
    assert.equal(sessions.length, 8);
    await page.reload();
    assert.equal((await readStore(page, "wt.v1.sessions")).length, 8);
    assert.equal(await page.evaluate(() => localStorage.getItem("importV2")), "1");

    await openCalendar(page);
    await selectCalendarDay(page, 1);
    await page.getByRole("button", { name: "Add a program", exact: true }).click();
    await page.getByRole("button", { name: "Upper", exact: true }).click();
    await page.getByLabel("Bench weight in kilograms").fill("70");
    await page.getByRole("button", { name: "Add to 1 November", exact: true }).click();
    await page.waitForSelector(".session-card");
    const stored = await readStore(page, "wt.v1.sessions");
    const added = stored.find((entry) => entry.date === "2026-11-01");
    assert.equal(added.title, "Upper");
    assert.equal(added.exercises[0].sets.length, 3);
    assert.equal(added.exercises[0].sets[0].w, 70);
    assert.equal(added.exercises[1].sets[0].w, 59);
    assert.equal(await page.locator(".session-body").first().isVisible(), true);
  }, { importHistory: true, importV2: true });

  await scenario("A workout survives browsing, shows a resume bubble, and sets can be added", async ({ page }) => {
    await startUpperFromList(page);
    assert.equal(await page.locator(".resume-bubble").count(), 0);
    await page.locator(".dial").click();
    await page.waitForTimeout(700);
    await page.locator(".set-box").first().click();
    await page.getByRole("button", { name: "Add a set", exact: true }).click();
    await page.waitForSelector(".screen-work-active");
    assert.equal(await page.locator(".set-box").count(), 4);
    await page.getByRole("button", { name: "Add a set", exact: true }).click();
    await page.getByRole("button", { name: "Add a set", exact: true }).click();
    assert.equal(await page.locator(".set-box").count(), 6);
    await page.getByRole("button", { name: "Add a set", exact: true }).click();
    await page.getByRole("button", { name: "Add a set", exact: true }).click();
    assert.equal(await page.locator(".set-box").count(), 8);
    await page.getByRole("button", { name: "Remove the last set", exact: true }).click();
    assert.equal(await page.locator(".set-box").count(), 7);
    await clickIcon(page, "Open training calendar");
    await page.waitForSelector(".screen-calendar");
    await page.waitForSelector(".resume-bubble");
    assert.match(await page.locator(".resume-bubble").textContent(), /^\d:\d\d$/);
    assert.equal(await page.locator(".resume-bubble svg").count(), 0);
    await page.locator(".resume-bubble").click();
    await page.waitForSelector(".screen-work-active");
    assert.equal(await page.locator(".resume-bubble").count(), 0);
    assert.equal(await page.locator(".set-box").count(), 7);
    const active = await readStore(page, "wt.v1.active");
    assert.equal(active.exercises[0].sets, 7);
    assert.equal(active.exercises[0].done.length, 7);
    await page.reload();
    await page.waitForSelector(".screen-work-active");
    assert.equal(await page.locator(".set-box").count(), 7);

    await page.getByRole("button", { name: "Quit workout", exact: true }).click();
    await page.waitForSelector(".modal-card");
    assert.match(await page.locator(".modal-card h2").textContent(), /Do you want to quit/);
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    assert.equal(await page.locator(".modal-card").count(), 0);
    assert.notEqual(await readStore(page, "wt.v1.active"), null);
    await page.getByRole("button", { name: "Quit workout", exact: true }).click();
    await page.locator(".modal-card .btn-primary").click();
    await page.waitForSelector(".screen-calendar");
    assert.equal(await readStore(page, "wt.v1.active"), null);
    assert.equal(await page.locator(".resume-bubble").count(), 0);
    const saved = await readStore(page, "wt.v1.sessions");
    assert.equal(saved[0].exercises[0].sets.length, 1);
  });

  await scenario("Calendar: add a set, swipe to edit or delete, drag the resume button", async ({ page }) => {
    await openCalendar(page);
    await selectCalendarDay(page, 19);
    await page.locator(".session-head").first().click();
    await page.locator(".session-exercise", { hasText: "Squat" }).click();
    await page.getByRole("button", { name: "Add a set", exact: true }).click();
    assert.equal(await page.locator(".exercise-edit-set").count(), 4);
    assert.equal(await page.getByLabel("Set 4 weight in kilograms").inputValue(), "75");
    await page.getByLabel("Set 4 reps").fill("5");
    await page.getByRole("button", { name: "Done", exact: true }).click();
    let stored = await readStore(page, "wt.v1.sessions");
    const lower = stored.find((entry) => entry.date === "2026-11-19");
    assert.equal(lower.exercises[0].sets.length, 4);
    assert.deepEqual(lower.exercises[0].sets[3], { w: 75, r: 5, t: "00:00" });

    const card = page.locator(".swipe-card").first();
    const box = await card.boundingBox();
    const cy = box.y + 40;
    await page.mouse.move(box.x + box.width - 20, cy);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width - 80, cy, { steps: 4 });
    await page.mouse.move(box.x + box.width - 150, cy, { steps: 4 });
    await page.mouse.up();
    await page.waitForSelector(".swipe-delete", { state: "visible" });
    await page.locator(".swipe-delete").click();
    await page.waitForSelector(".modal-card");
    await page.getByRole("button", { name: "Keep", exact: true }).click();
    assert.equal((await readStore(page, "wt.v1.sessions")).length, 7);
    const again = await page.locator(".swipe-card").first().boundingBox();
    await page.mouse.move(again.x + again.width - 20, again.y + 40);
    await page.mouse.down();
    await page.mouse.move(again.x + again.width - 80, again.y + 40, { steps: 4 });
    await page.mouse.move(again.x + again.width - 150, again.y + 40, { steps: 4 });
    await page.mouse.up();
    await page.waitForSelector(".swipe-delete", { state: "visible" });
    await page.locator(".swipe-delete").click();
    await page.getByRole("button", { name: "Delete", exact: true }).click();
    await page.waitForFunction(() => document.querySelectorAll(".modal-card").length === 0);
    stored = await readStore(page, "wt.v1.sessions");
    assert.equal(stored.length, 6);
    assert.equal(stored.some((entry) => entry.date === "2026-11-19"), false);

    await selectCalendarDay(page, 17);
    const card2 = page.locator(".swipe-card").first();
    const box2 = await card2.boundingBox();
    await page.mouse.move(box2.x + 20, box2.y + 40);
    await page.mouse.down();
    await page.mouse.move(box2.x + 80, box2.y + 40, { steps: 4 });
    await page.mouse.move(box2.x + 150, box2.y + 40, { steps: 4 });
    await page.mouse.up();
    await page.locator(".swipe-edit").click();
    await page.getByLabel("Workout name").fill("Upper B");
    await page.getByLabel("Workout date").fill("2026-11-18");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    stored = await readStore(page, "wt.v1.sessions");
    const edited = stored.find((entry) => entry.id === "import-v1-2026-11-17");
    assert.equal(edited.title, "Upper B");
    assert.equal(edited.date, "2026-11-18");

    await page.evaluate(() => { location.hash = "#list"; });
    await page.waitForSelector(".screen-list");
    await page.getByLabel("Open workout", { exact: true }).click();
    await page.getByRole("button", { name: "Start Upper workout" }).click();
    await page.waitForSelector(".screen-work-active");
    await clickIcon(page, "Open training calendar");
    await page.waitForSelector(".resume-bubble");
    await page.waitForTimeout(1000);
    const bubble = page.locator(".resume-bubble");
    const bb = await bubble.boundingBox();
    await page.mouse.move(bb.x + 32, bb.y + 32);
    await page.mouse.down();
    await page.mouse.move(bb.x - 120, bb.y - 200, { steps: 6 });
    await page.mouse.move(bb.x - 300, bb.y - 300, { steps: 6 });
    await page.mouse.up();
    await page.waitForTimeout(400);
    assert.equal(await page.locator(".screen-calendar").count(), 1);
    assert.equal(await bubble.evaluate((element) => element.style.left), "12px");
    const place = await readStore(page, "wt.v1.bubble");
    assert.equal(place.side, "left");
    await page.reload();
    await page.waitForSelector(".resume-bubble");
    assert.equal(await page.locator(".resume-bubble").evaluate((element) => element.style.left), "12px");
  }, { importHistory: true });

  await scenario("In-progress workout can be deleted by swiping, and the top bar order", async ({ page }) => {
    await page.evaluate(() => { location.hash = "#list"; });
    await page.waitForSelector(".screen-list");
    await page.getByLabel("Open workout", { exact: true }).click();
    await page.getByRole("button", { name: "Start Upper workout" }).click();
    await page.waitForSelector(".screen-work-active");
    const order = await page.locator(".work-topbar > *").evaluateAll((nodes) => nodes.map((node) => node.className.split(" ")[0] + (node.querySelector(".work-menu-toggle") ? "+menu" : "")));
    assert.ok(order.findIndex((name) => name.includes("work-quit-btn")) < order.findIndex((name) => name.includes("work-menu")), order.join(","));
    await page.getByLabel("Open menu").click();
    await page.getByLabel("Open training calendar").click();
    await page.waitForSelector(".screen-calendar");
    const card = page.locator(".swipe-card").first();
    const box = await card.boundingBox();
    const cy = box.y + 40;
    await page.mouse.move(box.x + box.width - 20, cy);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width - 80, cy, { steps: 4 });
    await page.mouse.move(box.x + box.width - 150, cy, { steps: 4 });
    await page.mouse.up();
    await page.waitForSelector(".swipe-delete", { state: "visible" });
    assert.equal(await page.locator(".swipe-edit").count(), 0);
    await page.locator(".swipe-delete").click();
    await page.getByRole("button", { name: "Delete", exact: true }).click();
    await page.waitForFunction(() => document.querySelectorAll(".resume-bubble").length === 0);
    assert.equal(await page.evaluate(() => localStorage.getItem("wt.v1.active")), null);
  });

  await scenario("Starting over an active workout asks first and Back keeps the program", async ({ page }) => {
    await startUpperFromList(page);
    await page.locator(".set-box").first().click();
    await page.evaluate(() => { location.hash = "#list"; });
    await page.waitForSelector(".screen-list");
    await page.locator(".program-card").nth(1).click();
    await page.getByRole("button", { name: "Start workout", exact: true }).click();
    await page.waitForSelector(".replace-confirm");
    assert.equal((await readStore(page, "wt.v1.active")).title, "Upper");
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    assert.equal(await page.locator(".replace-confirm").count(), 0);
    await page.getByRole("button", { name: "Start workout", exact: true }).click();
    await page.getByRole("button", { name: "Discard and start", exact: true }).click();
    await page.waitForSelector(".screen-work-active");
    assert.equal((await readStore(page, "wt.v1.active")).title, "Lower");
    await page.goBack();
    await page.waitForSelector(".screen-editor");
    assert.equal(await page.locator(".editor-title").inputValue(), "Lower");
  });

  await scenario("A workout keeps its start date and follows renames", async ({ page }) => {
    await startUpperFromList(page);
    await page.locator(".set-box").first().click();
    await page.evaluate(() => {
      const active = JSON.parse(localStorage.getItem("wt.v1.active"));
      active.date = "2026-01-02";
      localStorage.setItem("wt.v1.active", JSON.stringify(active));
      localStorage.setItem("wt.v1.sessions", JSON.stringify([
        { id: "p1", date: "2025-12-01", title: "Upper", exercises: [{ n: "Bench", sets: [{ r: 5, w: 60, t: "09:00" }] }] },
        { id: "p2", date: "2025-12-02", title: "Upper", exercises: [{ n: "bench", sets: [{ r: 5, w: 61, t: "09:00" }] }] }
      ]));
      location.hash = "#progress";
    });
    await page.reload();
    await page.locator(".progress-row").first().click();
    await page.locator(".exercise-edit-name").fill("Lat Pull Down");
    await page.keyboard.press("Enter");
    assert.equal(await page.locator(".exercise-edit-error").textContent(), "Name already used");
    await page.locator(".exercise-edit-name").fill("Bench press");
    await page.keyboard.press("Enter");
    const renamed = await readStore(page, "wt.v1.sessions");
    assert.deepEqual(renamed.map((entry) => entry.exercises[0].n), ["Bench press", "Bench press"]);
    assert.equal((await readStore(page, "wt.v1.active")).exercises[0].n, "Bench press");
    await page.evaluate(() => { location.hash = "#work"; });
    await page.waitForSelector(".screen-work-active");
    for (let index = 0; index < 4; index += 1) await page.locator(".next-button").click();
    await page.locator(".next-button").click();
    await page.locator(".modal-card .btn-primary").click();
    await page.waitForSelector(".screen-calendar");
    const finished = await readStore(page, "wt.v1.sessions");
    assert.equal(finished[finished.length - 1].date, "2026-01-02");
  });

  await scenario("Undo keeps later sessions and notes, and two-way notes do not repeat", async ({ page }) => {
    await seedBackupData(page, {
      sessions: [],
      programs: [{ id: "u", title: "Upper", items: [] }],
      notes: { "2026-01-02": "B" }
    });
    await page.evaluate(() => { location.hash = "#backup"; });
    await page.waitForSelector(".screen-backup");
    await uploadBackupFile(page, makeBackupPayload({
      sessions: [{ id: "z", date: "2026-01-03", title: "X", exercises: [] }],
      programs: [],
      notes: { "2026-01-02": "A\n\nB" }
    }));
    await page.getByRole("button", { name: "Apply merge", exact: true }).click();
    await page.waitForSelector(".backup-results .backup-card");
    assert.equal((await readBackupStores(page)).notes["2026-01-02"], "A\n\nB");
    await page.evaluate(() => {
      const list = JSON.parse(localStorage.getItem("wt.v1.sessions"));
      list.push({ id: "later", date: "2026-01-04", title: "New", exercises: [] });
      localStorage.setItem("wt.v1.sessions", JSON.stringify(list));
      const notes = JSON.parse(localStorage.getItem("notes"));
      notes["2026-01-04"] = "later note";
      localStorage.setItem("notes", JSON.stringify(notes));
    });
    await page.reload();
    await page.getByRole("button", { name: "Undo last merge", exact: true }).click();
    await page.getByRole("button", { name: "Restore backup", exact: true }).click();
    const stores = await readBackupStores(page);
    assert.deepEqual(stores.sessions.map((entry) => entry.id), ["later"]);
    assert.deepEqual(stores.notes, { "2026-01-02": "B", "2026-01-04": "later note" });
  });

  await scenario("Unreadable saved data is copied before it can be overwritten", async ({ page }) => {
    await page.evaluate(() => localStorage.setItem("wt.v1.sessions", "{broken"));
    await page.reload();
    await page.waitForSelector(".backup-message.is-error");
    assert.equal(await page.evaluate(() => localStorage.getItem("wt.v1.sessions.unreadable")), "{broken");
  });

  await scenario("Manifest, icons, service worker and static safety", async ({ page, baseUrl }) => {
    const manifestResponse = await page.request.get(`${baseUrl}/manifest.webmanifest`);
    assert.equal(manifestResponse.status(), 200);
    const manifest = await manifestResponse.json();
    assert.equal(manifest.name, "Workout Tracker");
    assert.equal(manifest.short_name, "Workout");
    assert.equal(manifest.display, "standalone");
    assert.equal(manifest.orientation, "portrait");
    assert.equal(manifest.start_url, "./");
    assert.equal(manifest.scope, "./");
    assert.equal(manifest.theme_color, "#10131A");
    assert.equal(manifest.background_color, "#10131A");
    assert.equal(manifest.icons.length, 3);
    assert.deepEqual(
      manifest.icons.map((icon) => [icon.src, icon.sizes, icon.type, icon.purpose]),
      [
        ["./icons/icon-192.png", "192x192", "image/png", "any"],
        ["./icons/icon-512.png", "512x512", "image/png", "any"],
        ["./icons/icon-maskable-512.png", "512x512", "image/png", "maskable"]
      ]
    );

    const iconFiles = [
      ["icons/icon-192.png", 192],
      ["icons/icon-512.png", 512],
      ["icons/icon-maskable-512.png", 512]
    ];
    iconFiles.forEach(([relativePath, expectedSize]) => {
      const buffer = fs.readFileSync(path.join(ROOT, relativePath));
      assert.equal(buffer.slice(1, 4).toString("ascii"), "PNG");
      assert.equal(buffer.readUInt32BE(16), expectedSize);
      assert.equal(buffer.readUInt32BE(20), expectedSize);
    });

    assert.equal(await page.locator('link[rel="manifest"]').count(), 1);
    assert.equal(await page.locator('link[rel="apple-touch-icon"]').count(), 1);
    assert.equal(await page.locator('meta[name="theme-color"]').count(), 2);

    const swInfo = await page.evaluate(async () => {
      if (!("serviceWorker" in navigator)) return null;
      const registration = await Promise.race([
        navigator.serviceWorker.ready,
        new Promise((resolve) => setTimeout(() => resolve(null), 10000))
      ]);
      if (!registration) return null;
      const worker = registration.active || registration.waiting || registration.installing;
      if (worker && worker.state !== "activated") {
        await new Promise((resolve) => {
          const timeout = setTimeout(resolve, 8000);
          worker.addEventListener("statechange", () => {
            if (worker.state === "activated" || worker.state === "redundant") {
              clearTimeout(timeout);
              resolve();
            }
          });
        });
      }
      const cacheNames = await caches.keys();
      return {
        scope: registration.scope,
        state: registration.active ? registration.active.state : null,
        scriptUrl: registration.active ? registration.active.scriptURL : null,
        cacheNames
      };
    });
    assert.ok(swInfo, "Service worker did not become ready");
    assert.equal(swInfo.state, "activated");
    assert.ok(swInfo.scriptUrl.endsWith("/sw.js"));
    assert.ok(swInfo.scope.endsWith("/"));
    assert.ok(swInfo.cacheNames.some((name) => name.startsWith("workout-tracker-shell-")));
    assert.ok(swInfo.cacheNames.includes("workout-tracker-shell-wt-v15"));

    const appSource = fs.readFileSync(path.join(ROOT, "app.js"), "utf8");
    assert.equal(/toISOString\s*\(/.test(appSource), false);
    assert.equal(/\b(?:alert|confirm|prompt)\s*\(/.test(appSource), false);
    assert.ok(appSource.includes('"wt.v1.programs"'));
    const swSource = fs.readFileSync(path.join(ROOT, "sw.js"), "utf8");
    assert.match(swSource, /const CACHE_VERSION = "wt-v15";/);
    assert.ok(appSource.includes('{ version: "v15",'));
    await page.getByRole("button", { name: "Version v15", exact: true }).click();
    assert.equal(await page.locator(".changelog-list li").count(), 15);
    assert.match(swSource, /skipWaiting/);
    assert.match(swSource, /cache: "reload"/);
    assert.match(swSource, /clients\.claim/);
    assert.match(swSource, /caches\.delete/);
    assert.equal(/toISOString\s*\(/.test(swSource), false);
  });

  /* --------------------------------------------------------------------- */

  await browser.close();
  await new Promise((resolve) => server.close(resolve));
  const failures = results.filter((result) => !result.ok);
  console.log(`\n${results.length - failures.length}/${results.length} checks passed.`);
  if (failures.length) {
    console.error("Failed checks:");
    failures.forEach((failure) => console.error(`- ${failure.name}`));
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(error && error.stack ? error.stack : error);
  process.exitCode = 1;
});
