// Pure data logic for logger files. No DOM, so it also runs under `node --test`.
import { DEFAULTS } from './settings.js';

export const COLS = ['t', 'state', 'flags', 'posture', 'motion', 'resp', 'snore'];
export const HEADER = 't,state,flags,posture,motion_mg,resp_0.1mg,snore_0.1mg';
export const AWAKE = 0, ASLEEP = 1, SUSPECT = 2, EVENT = 3, BOOT = 255;
export const MIN_RECORDS = 60;

const TYPES = { t: Uint32Array, state: Uint8Array, flags: Uint8Array, posture: Uint8Array,
  motion: Float32Array, resp: Float32Array, snore: Float32Array };

function pack(rows) {
  const data = {};
  COLS.forEach((c, k) => { data[c] = TYPES[c].from(rows, r => r[k]); });
  return data;
}

// One file may hold several power-ons; each becomes its own recording.
export function parseCsv(text) {
  const segments = [];
  let cur = [], bad = 0, ended = false, sawHeader = false;
  let start = null;
  const cut = () => { if (cur.length) segments.push({ rows: cur, start }); cur = []; start = null; };
  for (let line of text.replace(/^\uFEFF/, '').split(/\r\n|\n|\r/)) {
    // The Arduino serial monitor can prefix each line with "12:34:56.789 -> ".
    line = line.replace(/^\s*[\d:.]+\s*->\s*/, '').trim();
    if (!line) continue;
    if (line.startsWith('t,state,')) { cut(); sawHeader = true; ended = false; continue; }
    const clock = line.match(/^#\s*clock t=(\d+) epoch=(\d+)/); // the app told the device the time at second t
    if (clock) { start = (clock[2] - clock[1]) * 1000; continue; }
    if (/^#\s*end/i.test(line)) { ended = true; continue; }
    const parts = line.split(',');
    if (!/^\d/.test(line) || parts.length < 2) continue; // log chatter
    const r = parts.map(Number);
    if (r[1] === BOOT) { cut(); continue; }
    const ok = r.length === 7 && parts.every(p => p.trim() !== '') &&
      r.every(v => Number.isFinite(v) && v >= 0) && r[1] <= EVENT && r[3] <= 5;
    if (!ok) { bad++; continue; }
    if (cur.length && r[0] < cur[cur.length - 1][0]) cut(); // clock restarted
    cur.push(r);
  }
  cut();
  const kept = segments.filter(s => s.rows.length >= MIN_RECORDS);
  return { recordings: kept.map(s => pack(s.rows)), starts: kept.map(s => s.start), bad, ended, sawHeader, short: segments.length - kept.length };
}

// Identity comes from the opening records, so a later, longer dump of the same
// power-on updates the saved recording instead of duplicating it.
export function fingerprint(d) {
  let a = 2166136261, b = 5381;
  for (let i = 0; i < Math.min(MIN_RECORDS, d.t.length); i++)
    for (const c of COLS) {
      const v = Math.round(d[c][i]);
      a = Math.imul(a ^ v, 16777619);
      b = (Math.imul(b, 33) + v) | 0;
    }
  return (a >>> 0).toString(16) + (b >>> 0).toString(16);
}

export function toCsv(d) {
  const out = [HEADER];
  for (let i = 0; i < d.t.length; i++) out.push(COLS.map(c => d[c][i]).join(','));
  out.push('# end');
  return out.join('\n');
}

export function findEvents(d) {
  const events = [];
  let e = null;
  for (let i = 0; i < d.t.length; i++) {
    if (d.state[i] !== EVENT) { e = null; continue; }
    if (!e || d.t[i] - e.end > 2) {
      e = { start: d.t[i], end: d.t[i], seconds: 0, posture: d.posture[i], flags: 0 };
      events.push(e);
    }
    e.end = d.t[i];
    e.seconds++;
    e.flags |= d.flags[i];
  }
  return events;
}

export function summarize(d) {
  const n = d.t.length, events = findEvents(d), posture = [0, 0, 0, 0, 0, 0], hours = [];
  let sleep = 0, snore = 0;
  for (let i = 0; i < n; i++) {
    const h = Math.floor((d.t[i] - d.t[0]) / 3600);
    const row = hours[h] ??= { from: d.t[0] + h * 3600, sleep: 0, events: 0, snoreSum: 0 };
    if (d.state[i] === AWAKE) continue;
    sleep++; snore += d.snore[i];
    row.sleep++; row.snoreSum += d.snore[i];
    posture[d.posture[i]]++;
  }
  for (const e of events) hours[Math.floor((e.start - d.t[0]) / 3600)].events++;
  return {
    seconds: n, sleep, events: events.length,
    // A rate from a few minutes of sleep would be noise.
    perHour: sleep >= 1800 ? events.length / (sleep / 3600) : null,
    longest: events.reduce((m, e) => Math.max(m, e.seconds), 0),
    snore: sleep ? snore / sleep / 10 : null,
    posture, hours: hours.filter(Boolean),
  };
}

// Re-run the firmware's once-per-second decision with other thresholds.
export function classify(d, cfg) {
  const out = new Uint8Array(d.t.length);
  let still = 0, quiet = 0; // must match Decider in firmware/onyx_logger/logic.h
  for (let i = 0; i < out.length; i++) {
    if (d.motion[i] > cfg.motion_thr) { still = quiet = 0; continue; }
    if (++still < cfg.sleep_after) continue;
    // Flag 2: the motor shook the sensor, so this second says nothing about breathing.
    if (!(d.flags[i] & 2)) quiet = d.resp[i] >= cfg.resp_thr || d.snore[i] >= cfg.snore_thr ? 0 : quiet + 1;
    out[i] = quiet >= cfg.quiet_s ? EVENT : quiet >= 3 ? SUSPECT : ASLEEP;
  }
  return out;
}

export function lowerBound(a, x) {
  let lo = 0, hi = a.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (a[m] < x) lo = m + 1; else hi = m; }
  return lo;
}

export function demoData() {
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const rows = [], n = 6.5 * 3600;
  let quiet = 0, posture = 4;
  for (let t = 0; t < n; t++) {
    const awake = t < 1100 || (t > 11000 && t < 11700) || t > n - 500;
    if (awake) quiet = 0;
    else if (quiet) quiet--;
    else if (rnd() < 0.0016) quiet = 5 + Math.floor(rnd() * 14);
    if (rnd() < 0.0004) posture = Math.floor(rnd() * 6);
    const q = quiet > 0;
    rows.push([t, 0, 0, posture,
      Math.round(awake ? 40 + rnd() * 500 : 3 + rnd() * 9 + (rnd() < 0.0002 ? 180 : 0)),
      Math.round(q ? 4 + rnd() * 5 : 55 + 20 * Math.sin(t / 900) + rnd() * 25),
      Math.round(awake || q ? 5 + rnd() * 8 : 25 + 22 * Math.sin(t / 1500) + rnd() * 30)]);
  }
  const d = pack(rows);
  d.state = classify(d, DEFAULTS);
  d.flags = d.state.map(s => s === EVENT ? 1 : 0);
  return d;
}
