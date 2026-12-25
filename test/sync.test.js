import test from 'node:test';
import assert from 'node:assert/strict';
import { Device } from '../device.js';
import { simTransport } from '../sim.js';
import { sync, assemble } from '../sync.js';
import { demoData, rowAt, pack, concat, BOOT } from '../parser.js';
import { breathing, matchMarkers } from '../analyze.js';
import { makeBackup, readBackup } from '../backup.js';
import { storageState } from '../notice.js';
import { GAP, CLOCK } from '../records.js';

const head = n => { const d = demoData(), rows = []; for (let i = 0; i < n; i++) rows.push(rowAt(d, i)); return pack(rows); };
function memoryStore() {
  const s = { kv: {}, recs: {}, fail: false, getSync: async l => s.kv[l] && { ...s.kv[l] },
    commit: async ({ state, parts }) => {
      if (s.fail) throw new Error('quota');
      for (const p of parts) s.recs[p.id] = s.recs[p.id] ? concat(s.recs[p.id], pack(p.rows)) : pack(p.rows);
      s.kv[state.log] = state;
    } };
  return s;
}
async function connect(opts) { const tr = simTransport({ chunk: 4000, ...opts }), d = new Device(tr); await d.init(); return { d, tr }; }

test('offload copies everything exactly, then frees it', async () => {
  const data = head(7000), { d } = await connect({ data }), s = memoryStore();
  const r = await sync(d, s);
  assert.equal(r.saved, 7001); assert.deepEqual(Object.values(s.recs), [data]);
  assert.ok(d.status.first > 6900 && d.status.first <= 7001);
  assert.equal((await sync(d, s)).saved, 0);
});
test('nothing is freed when the browser cannot save', async () => {
  const { d } = await connect({ data: head(1000) }), s = memoryStore(); s.fail = true;
  await assert.rejects(sync(d, s), /quota/); await d.refresh(); assert.equal(d.status.first, 0);
});
test('a lost connection resumes without gaps or repeats', async () => {
  const data = head(7000), { d, tr } = await connect({ data }), s = memoryStore();
  const write = tr.write; let reads = 0;
  tr.write = async t => { if (t.startsWith('read') && ++reads === 13) { tr.onData('r 6000 AAAA'); tr.onClose(); } else await write(t); };
  await assert.rejects(sync(d, s), /נותק/);
  tr.write = write; const again = new Device(tr); await again.init(); await sync(again, s);
  assert.deepEqual(Object.values(s.recs), [data]);
});
test('a corrupted transfer is asked for again', async () => {
  const data = head(600), { d, tr } = await connect({ data }), s = memoryStore(), onData = tr.onData;
  let hit = false;
  tr.onData = t => { if (!hit && t.includes('r 100 ')) { hit = true; t = t.replace(/r 100 pg.{6}/, 'r 100 pgAAAAAA'); } onData(t); };
  const r = await sync(d, s);
  assert.ok(hit); assert.equal(r.damaged, 0); assert.deepEqual(Object.values(s.recs), [data]);
});
test('nights are split at midday, clocks applied, and lost time counted', () => {
  const row = (t, state = 0, number) => ({ t, state, posture: 0, number });
  const start = new Date(2026, 0, 1, 20).getTime();
  const items = [row(0, BOOT), row(5), row(6), row(7, CLOCK, start / 1000 + 7), row(8), row(9, GAP, 40), row(50), row(16 * 3600 + 5), row(0, BOOT), row(3)]
    .map((rec, i) => ({ i, rec }));
  const a = assemble({ log: 'x', next: 0 }, items, { boot: 8, start: start + 1e8 });
  assert.deepEqual(a.parts.map(p => [p.id, p.rows.length, p.start, p.lost]),
    [['x-1', 4, start, 40], ['x-7', 1, start, 0], ['x-9', 1, start + 1e8, 0]]);
  assert.equal(a.starts['x-0'], start);
});
test('breathing rate and pauses from the wave', () => {
  const d = demoData(), b = breathing(d);
  assert.ok(b.median > 14 && b.median < 22, `median ${b.median}`);
  assert.ok(b.pauses.length > 5);
  const real = i => d.resp[i] < 10;
  for (const p of b.pauses) assert.ok(real(Math.floor((p.start + p.end) / 2)), `pause at ${p.start}`);
});
test('markers look back in time', () => {
  const m = matchMarkers([{ at: 120000 }, { at: 200000 }], 0, [{ start: 95, end: 105 }], null);
  assert.deepEqual(m.map(x => [x.event, x.pause]), [[true, null], [false, null]]);
});
test('backup round-trips and refuses a cut-off file', async () => {
  const data = head(300), { wave, sound, batt, ...old } = head(100);
  const blob = makeBackup([{ meta: { id: 'a', start: 5, notes: 'שלום' }, data }, { meta: { id: 'b', start: null, notes: '' }, data: old }], [1, 2]);
  const bytes = new Uint8Array(await blob.arrayBuffer()), b = readBackup(bytes);
  assert.deepEqual(b.recordings.map(r => r.data), [data, old]); assert.equal(b.recordings[0].meta.notes, 'שלום'); assert.deepEqual(b.markers, [1, 2]);
  assert.throws(() => readBackup(bytes.subarray(0, 500)), /לא שלם/);
});
test('storage warnings grow while the device keeps recording', () => {
  const d = { at: 0, unsynced: 0, room: 12 * 3600, foreign: 0, log: 1 }, level = h => storageState(d, h * 3600e3)?.level;
  assert.deepEqual([level(0), level(1), level(3), level(13)], [undefined, 'info', 'warn', 'full']);
});
