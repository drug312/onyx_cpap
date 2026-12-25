// One file: a JSON line, then the packed records of each recording.
import { SIZE, encode, decode } from './records.js';
import { pack, rowAt } from './parser.js';

export function makeBackup(items, markers) {
  const head = { app: 'onyx', version: 2, markers, recordings: items.map(({ meta, data }) => ({ id: meta.id, boot: meta.boot, start: meta.start,
    notes: meta.notes, lost: meta.lost, added: meta.added, n: data.t.length, full: !!data.wave })) };
  const body = items.map(({ data }) => {
    const b = new Uint8Array(data.t.length * SIZE);
    for (let i = 0; i < data.t.length; i++) encode(rowAt(data, i), b.subarray(i * SIZE, (i + 1) * SIZE));
    return b;
  });
  return new Blob([JSON.stringify(head) + '\n', ...body], { type: 'application/octet-stream' });
}
export function readBackup(bytes) {
  const cut = bytes.indexOf(10);
  let head = null;
  try { head = JSON.parse(new TextDecoder().decode(bytes.subarray(0, cut))); } catch { /* reported below */ }
  if (cut < 0 || head?.app !== 'onyx' || head.version !== 2) throw new Error('לא קובץ גיבוי של האפליקציה');
  let at = cut + 1;
  if (bytes.length !== at + head.recordings.reduce((s, r) => s + r.n * SIZE, 0)) throw new Error('קובץ הגיבוי לא שלם');
  const recordings = head.recordings.map(({ n, full, ...meta }) => {
    const rows = [];
    for (let i = 0; i < n; i++, at += SIZE) {
      const r = decode(bytes.subarray(at, at + SIZE));
      if (!r) throw new Error('קובץ הגיבוי פגום');
      if (!full) { delete r.wave; delete r.sound; delete r.batt; }
      rows.push(r);
    }
    return { meta, data: pack(rows) };
  });
  return { recordings, markers: head.markers ?? [] };
}
