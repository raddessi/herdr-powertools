// node --test pace.test.mjs
// The port in pace.js against the statusline itself, on the same readings. Skipped when the
// statusline is not on this machine.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import * as mine from './pace.js';

const SL = path.join(os.homedir(), '.claude', 'statusline', 'statusline.mjs');
const found = fs.existsSync(SL) && process.env.CLAUDE_DAY_START_HOUR === undefined;
// Another statusline can be at that path. Its text is read for the functions compared here before
// it is imported: importing a statusline runs it, and one that reads its JSON from stdin never
// ends under `node --test`.
const NAMES = ['getPace', 'paceVerdict', 'formatBudget', 'usableMsBetween', 'addUsableMs', 'getBurn'];
function exportsAll(source) {
  const lists = [...source.matchAll(/export\s*\{([^}]*)\}/g)].map((m) => m[1]).join(',');
  return NAMES.every((n) => new RegExp(`\\b${n}\\b`).test(lists) || new RegExp(`export\\s+(?:async\\s+)?(?:function|const|let)\\s+${n}\\b`).test(source));
}
const has = found && exportsAll(fs.readFileSync(SL, 'utf8'));
const theirs = has ? await import(pathToFileURL(SL).href) : null;

// A small deterministic random walk over a few weeks, clock changes included.
function* readings() {
  let seed = 7;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  const base = Date.parse('2026-03-20T00:00:00Z');
  for (let i = 0; i < 4000; i++) {
    const resets = base + Math.floor(rnd() * 240) * 3_600_000 + Math.floor(rnd() * 60) * 60_000;
    const now = resets - Math.floor(rnd() * 7 * 86_400_000);
    const pct = Math.floor(rnd() * 105);
    yield { pct, resets, now };
  }
}

test('pace equals the statusline', { skip: !has }, () => {
  for (const { pct, resets, now } of readings()) {
    const a = mine.pace(pct, resets, now);
    const b = theirs.getPace({ sevenDay: pct, sevenDayResets: new Date(resets) }, new Date(now));
    if (b === null) { assert.equal(a, null); continue; }
    assert.equal(a.state, b.state);
    if (b.state === 'out') continue;
    assert.equal(a.projected, b.projected);
    assert.equal(a.runsOutAt, b.runsOutAt ? b.runsOutAt.getTime() : null);
    assert.equal(a.budgetPerDay, b.budgetPerDay);
    assert.deepEqual(mine.verdict(a), theirs.paceVerdict(b));
    if (a.budgetPerDay !== null) assert.equal(mine.formatBudget(a.budgetPerDay), theirs.formatBudget(a.budgetPerDay));
  }
});

test('usable time equals the statusline', { skip: !has }, () => {
  for (const { resets, now } of readings()) {
    const from = resets - mine.WEEK_MS;
    assert.equal(mine.usableMsBetween(from, now), theirs.usableMsBetween(new Date(from), new Date(now)));
    const ms = (now % 50) * 3_600_000;
    const b = theirs.addUsableMs(new Date(now), ms);
    assert.equal(mine.addUsableMs(now, ms), b ? b.getTime() : null);
  }
});

test('burst equals the statusline at the moment of the reading', { skip: !has }, () => {
  const resets = Date.parse('2026-11-29T04:00:00Z');
  const at = Date.parse('2026-11-24T15:00:00Z');
  const cases = [
    [[at - 40 * 60_000, 80], [at - 10 * 60_000, 84]],
    [[at - 60 * 60_000, 50], [at - 30 * 60_000, 60]],
    [[at - 30 * 60_000, 89]],
    [[at - 5 * 60_000, 80]],
  ];
  for (const samples of cases) for (const pct of [85, 90, 95, 99]) {
    const peak = Math.max(pct, ...samples.map((s) => s[1]));
    const b = theirs.getBurn({ sevenDay: pct, sevenDayResets: new Date(resets), week: { peak, samples } }, new Date(at));
    const a = mine.burn({ pct, resets, samples }, at, at - 1);
    if (b === null) { assert.equal(a, null); continue; }
    assert.equal(a.perHour, b.perHour);
    assert.equal(a.runsOutAt, b.runsOutAt.getTime());
  }
});

test('the staircase is flat at night and whole by the reset', () => {
  const resets = Date.parse('2026-11-29T04:00:00Z');
  const start = resets - mine.WEEK_MS;
  assert.equal(mine.evenAt(start, resets, start), 0);
  assert.equal(mine.evenAt(start, resets, resets), 100);
  const b = mine.bends(start, resets);
  for (let i = 1; i < b.length; i++) assert.ok(b[i] > b[i - 1]);
  for (let i = 1; i < b.length; i++) {
    const h = new Date((b[i] + b[i - 1]) / 2).getHours();
    const flat = mine.evenAt(start, resets, b[i]) === mine.evenAt(start, resets, b[i - 1]);
    assert.equal(flat, h < mine.DAY_START_HOUR);
  }
});

// ---- working days (setWorkDays): not in the statusline, so no comparison above uses them.
const H = 3_600_000;
const at = (y, mo, d, h = 0, mi = 0) => new Date(y, mo - 1, d, h, mi).getTime();
const MON_TO_FRI = [1, 2, 3, 4, 5];
// Mon 2026-06-01 00:00 to the next Monday, in local time (no clock change in June).
const wkStart = at(2026, 6, 1), wkEnd = at(2026, 6, 8);

test('a weekend is skipped when it is not a working day', () => {
  mine.setWorkDays(MON_TO_FRI);
  try {
    assert.equal(mine.usableMsBetween(wkStart, wkEnd), 5 * 16 * H);
    // Friday 23:00 to Monday 09:00: one hour on Friday, one on Monday.
    assert.equal(mine.usableMsBetween(at(2026, 6, 5, 23), at(2026, 6, 8, 9)), 2 * H);
    // Half the week's usable time is gone by Wednesday 20:00 (2.5 days of 5).
    assert.equal(mine.evenAt(wkStart, wkEnd, at(2026, 6, 3, 20)), 100 * (2 * 16 + 12) / 80);
    // The even pace is flat over the weekend.
    assert.equal(mine.evenAt(wkStart, wkEnd, at(2026, 6, 6, 12)), 100);
    assert.equal(mine.evenAt(wkStart, wkEnd, at(2026, 6, 7, 12)), 100);
    // addUsableMs steps over Saturday and Sunday: 2 usable hours after Friday 23:00 is Monday 09:00.
    assert.equal(mine.addUsableMs(at(2026, 6, 5, 23), 2 * H), at(2026, 6, 8, 9));
    // bends: no 08:00 on a day off, midnights stay.
    const b = mine.bends(wkStart, wkEnd);
    assert.ok(!b.includes(at(2026, 6, 6, 8)) && !b.includes(at(2026, 6, 7, 8)));
    assert.ok(b.includes(at(2026, 6, 6)) && b.includes(at(2026, 6, 7)) && b.includes(at(2026, 6, 8, 8)) === false);
    assert.ok(b.includes(at(2026, 6, 5, 8)));
  } finally { mine.setWorkDays(); }
});

test('every day counts again once the setting is unset or invalid', () => {
  const all = mine.usableMsBetween(wkStart, wkEnd);
  assert.equal(all, 7 * 16 * H);
  for (const bad of [undefined, null, [], 'mon', [9], [-1, 1.5]]) {
    mine.setWorkDays(MON_TO_FRI);
    mine.setWorkDays(bad);
    assert.equal(mine.usableMsBetween(wkStart, wkEnd), all);
  }
  assert.equal(mine.workDaysSig(), '');
  mine.setWorkDays(MON_TO_FRI);
  assert.notEqual(mine.workDaysSig(), '');
  mine.setWorkDays();
});

test('a window that starts on a weekend', () => {
  mine.setWorkDays(MON_TO_FRI);
  try {
    // Sat 06-06 08:00 to Sat 06-13 08:00: five working days in between, and nothing yet at the start.
    const start = at(2026, 6, 6, 8), end = at(2026, 6, 13, 8);
    assert.equal(mine.usableMsBetween(start, end), 5 * 16 * H);
    assert.equal(mine.evenAt(start, end, at(2026, 6, 7, 12)), 0);
    // On Sunday the elapsed time has the one-usable-day floor: no division by zero.
    const p = mine.pace(10, end, at(2026, 6, 7, 12));
    assert.equal(p.state, 'ok');
    assert.ok(Number.isFinite(p.projected));
    assert.equal(p.projected, 10 * 80 * H / mine.USABLE_DAY_MS);
    assert.equal(p.budgetPerDay, 90 * mine.USABLE_DAY_MS / (80 * H));
    // A window of days off only has nothing to pace.
    mine.setWorkDays([0]);
    assert.equal(mine.pace(10, at(2026, 6, 6, 20), at(2026, 6, 6, 10), 10 * H), null);
  } finally { mine.setWorkDays(); }
});

test('a run-out time lands after the weekend', () => {
  const resets = wkEnd;
  const now = at(2026, 6, 5, 20); // Friday 20:00, 4 usable hours before the weekend
  // Every day: 50% after 4 days of usable time-ish, so it runs dry on the weekend.
  mine.setWorkDays();
  const every = mine.pace(90, resets, now);
  assert.ok(every.runsOutAt && every.runsOutAt > at(2026, 6, 6) && every.runsOutAt < at(2026, 6, 8));
  // Mon-Fri: the same reading runs dry only after the weekend, on Monday (or not before the reset).
  mine.setWorkDays(MON_TO_FRI);
  try {
    const off = mine.pace(95, resets, now);
    assert.ok(off.runsOutAt === null || off.runsOutAt >= at(2026, 6, 8, 8));
    // A rate that does run dry: 80% by Thursday 20:00 (3.75 days of 5) projects past 100.
    const p = mine.pace(80, resets, at(2026, 6, 4, 20));
    assert.ok(p.runsOutAt);
    assert.equal(new Date(p.runsOutAt).getDay(), 5); // Friday: the weekend is not assumed
    assert.ok(p.runsOutAt < at(2026, 6, 6));
    // The same by 90% on Friday afternoon lands on Monday, not Saturday or Sunday.
    const q = mine.pace(97, at(2026, 6, 15), at(2026, 6, 5, 22));
    assert.ok(q.runsOutAt === null || [1, 2, 3, 4, 5].includes(new Date(q.runsOutAt).getDay()));
  } finally { mine.setWorkDays(); }
});

test('usable time over a week with a clock change', () => {
  const tz = process.env.TZ;
  process.env.TZ = 'America/Denver'; // clocks go back on 2026-11-01, a Sunday
  mine.setWorkDays(MON_TO_FRI);
  try {
    const start = at(2026, 10, 26), end = at(2026, 11, 2);
    assert.equal(end - start, 7 * 24 * H + H); // the week is an hour longer
    assert.equal(mine.usableMsBetween(start, end), 5 * 16 * H);
    // Sunday is a day off; but counted as a working day its 08:00 to midnight is still 16 h.
    mine.setWorkDays([0]);
    assert.equal(mine.usableMsBetween(start, end), 16 * H);
    mine.setWorkDays([0, 1]);
    assert.equal(mine.addUsableMs(at(2026, 10, 31, 12), 17 * H), at(2026, 11, 2, 9));
  } finally {
    mine.setWorkDays();
    if (tz === undefined) delete process.env.TZ; else process.env.TZ = tz;
  }
});
