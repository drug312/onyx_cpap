// Moves records from the device into the browser. The device is told to free records only after they are saved here.
import { BOOT } from './parser.js';
import { decode, fromBase64, SIZE, GAP, CLOCK } from './records.js';
const READ = 500, SAVE = 5000;

// Recordings are split at midday, so each night stays whole. Without a clock: every 24 hours.
function nightOf(start, t) {
  if (start == null) return 'u' + Math.floor(t / 86400);
  const d = new Date(start + t * 1000 - 12 * 3600e3);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

// Pure: sorts records into recordings. `cur` is the device's current power-on: { boot, start }.
export function assemble(state, items, cur) {
  const s = { ...state }, parts = new Map(), starts = {};
  let damaged = 0;
  for (const { i, rec } of items) {
    s.next = i + 1;
    if (!rec) { damaged++; continue; }
    if (rec.state === BOOT) { s.boot = i; s.start = null; s.rec = null; continue; }
    if (s.boot == null) s.boot = cur.boot >= 0 && i > cur.boot ? cur.boot : i;
    if (s.start == null && s.boot === cur.boot && cur.start != null) s.start = starts[s.boot] = cur.start;
    if (rec.state === CLOCK) { s.start = starts[s.boot] = (rec.number - rec.t) * 1000; continue; }
    if (rec.state === GAP) { s.lost = (s.lost ?? 0) + rec.number; continue; }
    if (rec.state > 3 || rec.posture > 5) { damaged++; continue; }
    const night = nightOf(s.start, rec.t), learned = s.night?.[0] === 'u' && night[0] !== 'u';
    if (!s.rec || (night !== s.night && !learned)) s.rec = `${s.log}-${i}`;
    s.night = night;
    let p = parts.get(s.rec);
    if (!p) parts.set(s.rec, p = { id: s.rec, boot: `${s.log}-${s.boot}`, start: s.start, rows: [], lost: 0 });
    p.start = s.start;
    if (s.lost) { p.lost += s.lost; s.lost = 0; }
    p.rows.push(rec);
  }
  return { state: s, parts: [...parts.values()], starts: Object.fromEntries(Object.entries(starts).map(([b, v]) => [`${s.log}-${b}`, v])), damaged };
}

async function readBatch(dev, from, n) {
  for (let attempt = 1; ; attempt++) {
    const items = [];
    let gone = null;
    try {
      await dev.request(`read ${from} ${n}`, line => {
        const m = line.match(/^r (\d+) (\S+)$/);
        if (!m || Number(m[1]) !== from + items.length) return; // a gap ends the usable part
        try { const b = fromBase64(m[2]); if (b.length === SIZE) items.push({ i: Number(m[1]), rec: decode(b) }); } catch { /* cut-off line */ }
      }, 15000);
    } catch (e) { gone = e; }
    // A bad checksum may be a transfer error, so ask again before believing it.
    const good = items.length === n && items.every(x => x.rec);
    if (gone || good || attempt === 3) {
      if (!gone && items.length < n) gone = new Error('חסרות רשומות בהעברה');
      const bad = items.findIndex(x => !x.rec);
      if (gone && bad >= 0) items.length = bad; // could still be fine on the device, so do not confirm it
      return { items, gone };
    }
  }
}

export async function sync(dev, store, { demo = false, onProgress } = {}) {
  await dev.refresh();
  const { first, next: end, boot, epoch } = dev.status, log = String(dev.info.log);
  const cur = { boot, start: epoch ? epoch * 1000 : null };
  let st = await store.getSync(log) ?? { log, next: first };
  if (st.next < first || st.next > end) st = { log, next: first }; // another phone took them, or the log was wiped
  let saved = 0, damaged = 0;
  const from = st.next;
  while (st.next < end) {
    let items = [], gone = null;
    while (items.length < SAVE && !gone && st.next + items.length < end) {
      const at = st.next + items.length, r = await readBatch(dev, at, Math.min(READ, end - at));
      items.push(...r.items); gone = r.gone;
      onProgress?.((at + r.items.length - from) / (end - from));
    }
    if (items.length) {
      const a = assemble(st, items, cur);
      await store.commit(a, { demo }); // throws if the browser could not save, and then nothing is freed
      st = a.state; saved += items.length; damaged += a.damaged;
    }
    if (gone) throw gone;
    await dev.request(`free ${st.next}`);
  }
  if (st.next > first && !saved) await dev.request(`free ${st.next}`); // an earlier confirmation may have been lost
  await dev.refresh();
  return { saved, damaged };
}
