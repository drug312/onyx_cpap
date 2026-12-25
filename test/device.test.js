import test from 'node:test';
import assert from 'node:assert/strict';
import { Device } from '../device.js';
import { simTransport } from '../sim.js';
import { parseCsv, classify, demoData, summarize } from '../parser.js';
import { DEFAULTS } from '../settings.js';

async function connect(opts) { const tr = simTransport(opts), d = new Device(tr); await d.init(); return { d, tr }; }

test('handshake and settings survive lines split across packets', async () => {
  const { d } = await connect({ chunk: 3 });
  assert.equal(d.info.proto, 1); assert.deepEqual(d.config, DEFAULTS);
  await d.set({ motion_thr: 120, resp_thr: 15 });
  assert.equal(d.config.motion_thr, 120); assert.equal(d.config.resp_thr, 15);
  await d.request('defaults'); await d.refresh();
  assert.deepEqual(d.config, DEFAULTS);
});
test('motor strength above the safe limit is refused and nothing changes', async () => {
  const { d } = await connect();
  await assert.rejects(d.set({ motion_thr: 99, motor_pwm: 179 }), /range motor_pwm/);
  await d.refresh(); assert.deepEqual(d.config, DEFAULTS);
});
test('dump parses, with the power-on time', async () => {
  const { d } = await connect({ chunk: 180 });
  const p = parseCsv(await d.dump());
  assert.deepEqual(p.recordings, [demoData()]); assert.equal(p.ended, true);
  assert.ok(Math.abs(p.starts[0] + 6.5 * 3600e3 - Date.now()) < 5000);
});
test('losing the connection mid-dump keeps what arrived', async () => {
  const { d, tr } = await connect();
  const w = tr.write;
  tr.write = async s => s.startsWith('dump') ? (tr.onData('#dump records=9\nt,state\n1,1,0'), tr.onData(',4,5,6,7\n2,'), tr.onClose()) : w(s);
  await assert.rejects(d.dump(), e => e.partial === 't,state\n1,1,0,4,5,6,7');
  await assert.rejects(d.request('get'), /לא מחובר/);
});
test('a silent device times out and the next command still works', async () => {
  const { d, tr } = await connect(), w = tr.write;
  tr.write = async () => {};
  await assert.rejects(d.request('status', undefined, 30), /לא ענה/);
  tr.write = w; await d.refresh();
});
test('a stricter respiration threshold marks more events', () => {
  const d = demoData(), n = cfg => summarize({ ...d, state: classify(d, { ...DEFAULTS, ...cfg }) }).events;
  assert.ok(n({}) > 5); assert.equal(n({ quiet_s: 60 }), 0); assert.ok(n({ quiet_s: 4 }) > n({}));
});
