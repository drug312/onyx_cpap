import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { classify, demoData } from '../parser.js';
import { encode, decode } from '../records.js';
import { SETTINGS, DEFAULTS } from '../settings.js';

const skip = spawnSync('g++', ['--version']).status !== 0 && 'g++ not installed';
let bin;
const run = (args, input) => {
  bin ??= (() => { const b = join(mkdtempSync(join(tmpdir(), 'onyx-')), 'host');
    execFileSync('g++', ['-Wall', '-o', b, new URL('firmware-host.cpp', import.meta.url).pathname]); return b; })();
  return execFileSync(bin, args, { input, encoding: 'utf8', maxBuffer: 1e8 }).trim();
};
test('firmware and app make the same decisions, also around motor pulses', { skip }, () => {
  const d = demoData();
  d.flags = d.flags.map((_, i) => i % 97 < 2 ? 2 : 0);
  const out = run(['classify'], Array.from(d.t, (_, i) => `${d.motion[i]} ${d.resp[i]} ${d.snore[i]} ${d.flags[i]}`).join('\n'));
  assert.deepEqual(out.split('\n').map(Number), [...classify(d, DEFAULTS)]);
});
test('firmware and app agree on settings', { skip }, () => {
  const fw = Object.fromEntries(run(['keys']).split('\n').map(l => l.split(' ')).map(([k, ...v]) => [k, v.map(Number)]));
  assert.deepEqual(fw, { ...Object.fromEntries(SETTINGS.map(s => [s.key, [s.min, s.max, s.def]])), vib: [0, 1, 0] });
});
test('settings apply all or nothing', { skip }, () => {
  assert.match(run(['set', 'quiet_s=10 vib=1']), /^ok 80 240 20 20 10 1 /);
  for (const bad of ['quiet_s=10 motor_pwm=179', 'quiet_s=10 x=1', 'quiet_s=1a', 'quiet_s', ''])
    assert.match(run(['set', bad]), /^(range|unknown key|syntax) 80 240 20 20 8 0 120 500 1500$/);
});
test('three pulses, then a minute of rest', { skip }, () => {
  assert.equal(run(['ladder']), '100:500 105:1500 110:1500 170:500 175:1500 181:500 186:1500 191:1500');
});
test('breathing, snoring and movement land in their own channel', { skip }, () => {
  const tone = (hz, amp) => run(['tone', hz, amp]).split(' ').map(Number);
  const breath = tone(0.5, 10), snore = tone(50, 10), still = tone(1, 0);
  assert.ok(breath[1] > 40 && breath[2] < 5, `breath ${breath}`);
  assert.ok(snore[2] > 40 && snore[1] < 10, `snore ${snore}`);
  assert.deepEqual(still, [0, 0, 0, 4, ...Array(5).fill([0, 0, 10000]).flat()]);
  assert.ok(new Set(breath.slice(4).filter((_, i) => i % 3 === 2)).size > 1, 'the wave moves');
  assert.ok(tone(1, 300)[0] > 80);
});
test('storage never overwrites, wraps, restarts and survives power cuts', { skip }, () => {
  assert.match(run(['ring']), /^ok \d+$/);
});
test('packed records are the same in firmware and app', { skip }, () => {
  const r = { state: 3, flags: 1, posture: 4, t: 70000, motion: 300, resp: 21, snore: 9, sound: 41, batt: 3900, wave: Int16Array.from({ length: 15 }, (_, i) => i * 700 - 5000) };
  const bytes = encode(r);
  assert.equal(run(['record']), Buffer.from(bytes).toString('hex'));
  const { number, ...back } = decode(bytes);
  assert.deepEqual(back, r);
  bytes[20] ^= 1; assert.equal(decode(bytes), null);
});
