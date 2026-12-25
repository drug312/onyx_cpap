import { lowerBound, EVENT } from './parser.js';

export const STATES = ['ער', 'ישן', 'חשד', 'אירוע'];
const TOP = 10, BOTTOM = 22, LEFT = 46, RIGHT = 10;
const nice = v => {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  return [1, 2, 5, 10].map(m => m * p).find(m => m >= v);
};

// Charts share one time window; each has its own single y axis.
export function drawCharts(root, d, view, clock, cursor, markers = []) {
  const css = getComputedStyle(document.documentElement);
  const color = n => css.getPropertyValue(n).trim();
  for (const canvas of root.querySelectorAll('canvas')) {
    const w = canvas.clientWidth, h = canvas.clientHeight, dpr = devicePixelRatio || 1;
    if (!w) continue;
    canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
    const g = canvas.getContext('2d');
    g.scale(dpr, dpr);
    g.direction = 'ltr';
    g.font = '12px system-ui, sans-serif';
    const pw = w - LEFT - RIGHT, ph = h - TOP - BOTTOM;
    const x = t => LEFT + (t - view[0]) / (view[1] - view[0]) * pw;

    // time axis
    g.lineWidth = 1; g.fillStyle = color('--ink2');
    const step = [10, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 14400, 21600]
      .find(s => (view[1] - view[0]) / s * 62 <= pw) || 43200;
    const off = clock.offset % step;
    for (let t = Math.ceil((view[0] + off) / step) * step - off; t <= view[1]; t += step) {
      const px = x(t);
      g.strokeStyle = color('--grid');
      g.beginPath(); g.moveTo(px, TOP); g.lineTo(px, TOP + ph); g.stroke();
      g.textAlign = px < LEFT + 20 ? 'left' : px > w - 24 ? 'right' : 'center';
      g.fillText(clock.label(t, step < 60), px, h - 5);
    }
    const i0 = lowerBound(d.t, view[0]), i1 = lowerBound(d.t, view[1] + 1);
    const cols = Math.max(1, Math.floor(pw));
    const kind = canvas.dataset.kind;

    if (kind === 'state') {
      const lane = ph / 4;
      const seen = STATES.map(() => new Uint8Array(cols + 1));
      for (let i = i0; i < i1; i++) seen[d.state[i]][Math.round((x(d.t[i]) - LEFT) / pw * cols)] = 1;
      const wide = Math.max(1.2, pw / (view[1] - view[0]) + 1); // overlap hides rounding seams
      seen.forEach((s, k) => {
        const y = TOP + k * lane;
        g.fillStyle = color('--ink2'); g.textAlign = 'right';
        g.fillText(STATES[k], LEFT - 6, y + lane / 2 + 4);
        g.fillStyle = color(k === EVENT ? '--s2' : k ? '--s1' : '--mute');
        for (let c = 0; c <= cols; c++) if (s[c])
          g.fillRect(LEFT + c, y + 3, Math.min(k === EVENT ? Math.max(2, wide) : wide, w - RIGHT - LEFT - c), lane - 6);
      });
    } else if (kind === 'wave') {
      g.textAlign = 'center';
      if (view[1] - view[0] > 900) { g.fillText('הגדל עד 15 דקות כדי לראות את הגל', LEFT + pw / 2, TOP + ph / 2); continue; }
      let max = 0;
      for (let i = i0 * 5; i < i1 * 5; i++) max = Math.max(max, Math.abs(d.signal[i]));
      max = nice(max);
      const y = v => TOP + ph / 2 - v / max * ph / 2;
      g.textAlign = 'right';
      for (const v of [-max, 0, max]) {
        g.strokeStyle = color(v ? '--grid' : '--axis');
        g.beginPath(); g.moveTo(LEFT, y(v)); g.lineTo(w - RIGHT, y(v)); g.stroke();
        g.fillText(String(v), LEFT - 6, y(v) + 4);
      }
      g.strokeStyle = color('--s1'); g.lineWidth = view[1] - view[0] > 180 ? 1.25 : 2; g.lineJoin = 'round';
      g.beginPath();
      for (let i = i0; i < i1; i++) for (let k = 0; k < 5; k++) {
        const px = Math.min(w - RIGHT, x(d.t[i] + k / 5));
        if (!k && (i === i0 || d.t[i] - d.t[i - 1] > 1)) g.moveTo(px, y(d.signal[i * 5])); else g.lineTo(px, y(d.signal[i * 5 + k]));
      }
      g.stroke();
    } else {
      const src = d[kind], scale = kind === 'resp' || kind === 'snore' ? 10 : 1, peak = kind !== 'resp' && kind !== 'bpm';
      const val = new Float64Array(cols), cnt = new Uint32Array(cols);
      for (let i = i0; i < i1; i++) {
        if (Number.isNaN(src[i])) continue;
        const c = Math.min(cols - 1, Math.floor((x(d.t[i]) - LEFT) / pw * cols)), v = src[i] / scale;
        val[c] = peak ? Math.max(val[c], v) : val[c] + v;
        cnt[c]++;
      }
      let max = 0;
      for (let c = 0; c < cols; c++) { if (!peak && cnt[c]) val[c] /= cnt[c]; max = Math.max(max, val[c]); }
      max = nice(max);
      const y = v => TOP + ph - v / max * ph;
      g.textAlign = 'right';
      for (const v of [0, max / 2, max]) {
        g.strokeStyle = color(v ? '--grid' : '--axis');
        g.beginPath(); g.moveTo(LEFT, y(v)); g.lineTo(w - RIGHT, y(v)); g.stroke();
        g.fillStyle = color('--ink2');
        g.fillText(String(+v.toFixed(2)), LEFT - 6, y(v) + 4);
      }
      g.strokeStyle = color('--s1');
      g.lineWidth = view[1] - view[0] > 3600 ? 1.25 : 2; g.lineJoin = g.lineCap = 'round';
      g.beginPath();
      const gap = Math.max(2, pw / (view[1] - view[0]) * 3);
      let last = -1e9;
      for (let c = 0; c < cols; c++) {
        if (!cnt[c]) continue;
        if (c - last > gap) g.moveTo(LEFT + c, y(val[c])); else g.lineTo(LEFT + c, y(val[c]));
        last = c;
      }
      g.stroke();
    }
    for (const t of markers) if (t >= view[0] && t <= view[1]) {
      g.strokeStyle = g.fillStyle = color('--ink2'); g.lineWidth = 1.5;
      g.setLineDash([6, 4]); g.beginPath(); g.moveTo(x(t), TOP); g.lineTo(x(t), TOP + ph); g.stroke(); g.setLineDash([]);
      g.beginPath(); g.moveTo(x(t) - 5, 1); g.lineTo(x(t) + 5, 1); g.lineTo(x(t), TOP); g.fill();
    }
    if (cursor != null && cursor >= view[0] && cursor <= view[1]) {
      g.strokeStyle = color('--ink'); g.lineWidth = 1;
      g.beginPath(); g.moveTo(x(cursor), TOP); g.lineTo(x(cursor), TOP + ph); g.stroke();
    }
  }
}

export function timeAt(canvas, clientX, view) {
  const r = canvas.getBoundingClientRect();
  const f = (clientX - r.left - LEFT) / (r.width - LEFT - RIGHT);
  return view[0] + Math.max(0, Math.min(1, f)) * (view[1] - view[0]);
}
