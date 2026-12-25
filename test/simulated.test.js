// The real firmware.cpp, on pretend hardware, talking to the real app code.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Device, parsePairs } from '../device.js';
import { sync } from '../sync.js';
import { DEFAULTS } from '../settings.js';
import { pack, concat, summarize, parseCsv } from '../parser.js';

const skip = spawnSync('g++', ['--version']).status !== 0 && 'g++ not installed';
const path = f => new URL(f, import.meta.url).pathname;
let bin;
function build() {
  const dir = mkdtempSync(join(tmpdir(), 'onyx-fw-'));
  for (const f of ['Arduino', 'Adafruit_TinyUSB', 'bluefruit', 'Adafruit_LittleFS', 'InternalFileSystem', 'Adafruit_SPIFlash', 'LSM6DS3', 'PDM', 'Wire'])
    writeFileSync(join(dir, f + '.h'), `#include "${path('stubs.h')}"\n`);
  writeFileSync(join(dir, 'main.cpp'), `#include "${path('../firmware/onyx_logger/firmware.cpp')}"\nint main() { setup(); for (;;) loop(); }\n`);
  execFileSync('g++', ['-O1', '-std=c++17', '-w', '-I', dir, '-o', join(dir, 'fw'), join(dir, 'main.cpp')]);
  return join(dir, 'fw');
}
async function start(t) {
  const p = spawn(bin ??= build()), tr = { write: async s => { p.stdin.write(s); }, close: () => p.kill() };
  t.after(() => p.kill());
  p.stdout.setEncoding('latin1').on('data', s => tr.onData?.(s));
  const d = new Device(tr);
  d.run = async s => { let out; await d.request(`!run ${s}`, l => { if (l.startsWith('#stub')) out = parsePairs(l); }, 20000); return out; };
  return d;
}
const memory = () => ({ kv: {}, recs: {}, lost: 0, async getSync(l) { return this.kv[l]; }, async commit({ state, parts }) {
  for (const p of parts) { this.lost += p.lost; const x = pack(p.rows); this.recs[p.id] = this.recs[p.id] ? concat(this.recs[p.id], x) : x; }
  this.kv[state.log] = state;
} });

test('settings: read, store, refuse', { skip }, async t => {
  const d = await start(t); await d.init();
  assert.deepEqual(d.config, DEFAULTS);
  await d.set({ quiet_s: 10 }); assert.equal(d.config.quiet_s, 10);
  await assert.rejects(d.set({ quiet_s: 9, motor_pwm: 200 }), /range/);
  await d.refresh(); assert.equal(d.config.quiet_s, 10);
});
test('records, detects quiet, offloads, frees, and keeps going', { skip }, async t => {
  const d = await start(t), s = memory(); await d.run(700); await d.init();
  assert.equal((await sync(d, s)).damaged, 0);
  assert.ok(d.status.first > 0);
  await d.run(300); await sync(d, s);
  const [data, ...rest] = Object.values(s.recs), sum = summarize(data);
  assert.equal(rest.length, 0);
  assert.deepEqual([...data.t].slice(1).map((v, i) => v - data.t[i]).filter(x => x !== 1), []); // no gap, no repeat
  assert.ok(data.t.at(-1) >= 998);
  assert.equal(sum.events, 4, 'one per simulated pause while asleep');
  assert.ok(sum.bpm > 16 && sum.bpm < 20, `bpm ${sum.bpm}`);
  assert.equal(sum.pauses, 4);
  assert.equal(Math.round(data.wave[2] / 100), 100);
});
test('full memory: stops, keeps everything, reports the lost time', { skip }, async t => {
  const d = await start(t), s = memory(); await d.run(1700); await d.init();
  assert.equal(d.status.room, 0); assert.equal(d.status.first, 0); assert.equal(d.status.log, 0);
  await sync(d, s); await d.run(100); await sync(d, s);
  const data = Object.values(s.recs)[0];
  assert.equal(data.t[0], 1); assert.ok(s.lost > 330 && s.lost < 345, `lost ${s.lost}`);
  assert.equal(data.t.length + s.lost, data.t.at(-1));
});
test('vibration: off by default, limited, and always stops', { skip }, async t => {
  const d = await start(t); await d.init();
  assert.equal((await d.run(700)).max, 0);
  await d.set({ vib: 1, motor_pwm: 178 });
  const m = await d.run(200);
  assert.equal(m.max, 178); assert.equal(m.pwm, 0);
  assert.ok(m.ms >= 500 && m.ms <= 2100, `on for ${m.ms} ms`); // one 7 s event: 0.5 s, perhaps 1.5 s more
});
test('USB text dump opens in the app', { skip }, async t => {
  const d = await start(t), out = []; await d.run(120); await d.init(); await d.run(2);
  await d.request('dump', l => out.push(l));
  const p = parseCsv(out.join('\n'));
  assert.equal(p.bad, 0); assert.ok(p.recordings[0].wave); assert.ok(Math.abs(p.starts[0] + 120e3 - Date.now()) < 5000);
});
