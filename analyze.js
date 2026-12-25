// Breathing from the stored waveform (5 samples a second, 3 axes). Experimental: not checked against real nights.
import { ASLEEP } from './parser.js';
const HZ = 5, BLOCK = 30, LOOK = 60;
export const PAUSE_S = 8;

// Projects each 30 s block on the axis that moved most, after removing slow drift.
export function breathSignal(d) {
  if (!d.wave) return null;
  const n = d.t.length, m = n * HZ, out = new Float32Array(m), ch = [0, 1, 2].map(() => new Float32Array(m));
  for (let a = 0; a < 3; a++) {
    const sum = new Float64Array(m + 1), half = HZ * 4;
    for (let i = 0; i < m; i++) sum[i + 1] = sum[i] + d.wave[i * 3 + a] / 10;
    for (let i = 0; i < m; i++) {
      const lo = Math.max(0, i - half), hi = Math.min(m, i + half + 1);
      ch[a][i] = d.wave[i * 3 + a] / 10 - (sum[hi] - sum[lo]) / (hi - lo);
    }
  }
  let last = [0, 0, 1];
  for (let s = 0; s < m; s += BLOCK * HZ) {
    const e = Math.min(m, s + BLOCK * HZ), c = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
    for (let i = s; i < e; i++) for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) c[a][b] += ch[a][i] * ch[b][i];
    let v = last.map(x => x + 0.01);
    for (let k = 0; k < 20; k++) {
      const w = c.map(r => r[0] * v[0] + r[1] * v[1] + r[2] * v[2]), len = Math.hypot(...w);
      if (!len) break;
      v = w.map(x => x / len);
    }
    if (v[0] * last[0] + v[1] * last[1] + v[2] * last[2] < 0) v = v.map(x => -x); // keep the direction between blocks
    last = v;
    for (let i = s; i < e; i++) out[i] = ch[0][i] * v[0] + ch[1][i] * v[1] + ch[2][i] * v[2];
  }
  return out;
}

export function breathing(d) {
  const sig = breathSignal(d);
  if (!sig) return null;
  const n = d.t.length, bpm = new Float32Array(n).fill(NaN), rates = [], pauses = [];
  const usable = i => d.state[i] >= ASLEEP && !(d.flags[i] & 2);
  // Rate: strongest repetition within each block, 6-75 breaths a minute.
  for (let s = 0; s + BLOCK <= n; s += BLOCK) {
    let ok = d.t[s + BLOCK - 1] - d.t[s] === BLOCK - 1;
    for (let i = s; ok && i < s + BLOCK; i++) ok = usable(i);
    if (!ok) continue;
    const x = sig.subarray(s * HZ, (s + BLOCK) * HZ), r = [];
    let e0 = 0;
    for (const v of x) e0 += v * v;
    if (e0 / x.length < 0.25) continue; // below 0.5 mg: noise
    for (let lag = 3; lag <= 51; lag++) {
      let p = 0, a = 0, b = 0;
      for (let i = lag; i < x.length; i++) { p += x[i] * x[i - lag]; a += x[i] ** 2; b += x[i - lag] ** 2; }
      r[lag] = p / Math.sqrt(a * b || 1);
    }
    let best = 0;
    for (let lag = 4; lag <= 50; lag++) if (r[lag] >= r[lag - 1] && r[lag] >= r[lag + 1] && r[lag] > 0.4) best = Math.max(best, r[lag]);
    if (!best) continue;
    // The first peak close to the best one is the breath itself; later ones are its multiples.
    let lag = 4;
    while (!(r[lag] >= r[lag - 1] && r[lag] >= r[lag + 1] && r[lag] > best * 0.85)) lag++;
    const den = r[lag - 1] - 2 * r[lag] + r[lag + 1], fine = lag + (den ? (r[lag - 1] - r[lag + 1]) / (2 * den) : 0);
    const rate = 60 * HZ / fine;
    bpm.fill(rate, s, s + BLOCK); rates.push(rate);
  }
  // Pauses: strength falls below a quarter of what was usual over the last minute.
  const power = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let p = 0;
    for (let k = 0; k < HZ; k++) p += sig[i * HZ + k] ** 2;
    power[i] = Math.sqrt(p / HZ);
  }
  let usual = [], run = null;
  const close = () => { if (run && run.seconds >= PAUSE_S) pauses.push(run); run = null; };
  for (let i = 0; i < n; i++) {
    if (!usable(i) || (i && d.t[i] - d.t[i - 1] !== 1)) { close(); usual = []; continue; }
    const smooth = (power[i] + power[Math.max(0, i - 1)] + power[Math.min(n - 1, i + 1)]) / 3;
    const typical = usual.length >= 20 ? [...usual].sort((a, b) => a - b)[usual.length >> 1] : 0;
    if (typical > 0.5 && smooth < typical / 4) {
      run ??= { start: d.t[i], end: d.t[i], seconds: 0 };
      run.end = d.t[i]; run.seconds++;
      if (run.seconds > 120) { run = null; usual = []; } // the signal itself is gone, not one breath
      continue;
    }
    close();
    usual.push(smooth);
    if (usual.length > LOOK) usual.shift();
  }
  close();
  rates.sort((a, b) => a - b);
  return { bpm, signal: sig, pauses, median: rates.length ? rates[rates.length >> 1] : null };
}

// A person presses the button after hearing something, so look back further than ahead.
export function matchMarkers(markers, start, events, pauses) {
  const hit = (list, t) => list?.some(e => e.start - 10 <= t && t <= e.end + 30) ?? null;
  return markers.map(m => { const t = (m.at - start) / 1000; return { at: m.at, t, event: hit(events, t), pause: hit(pauses, t) }; });
}
