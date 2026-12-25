import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCsv, summarize, findEvents, fingerprint, toCsv, demoData, HEADER } from '../parser.js';

const rows = (n, f = () => 1, seed = 0) => Array.from({ length: n }, (_, t) => `${t},${f(t)},0,4,${5 + seed},${60 + t % 7},20`);
const boot = '0,255,0,0,0,0,0';

test('splits power-ons at boot markers and clock restarts', () => {
  const p = parseCsv([HEADER, boot, ...rows(100), boot, ...rows(80), ...rows(70), '# end'].join('\r\n'));
  assert.deepEqual(p.recordings.map(r => r.t.length), [100, 80, 70]);
  assert.equal(p.ended, true);
});
test('reports truncated files, damaged rows and short power-ons', () => {
  const p = parseCsv(['status: ok', HEADER, ...rows(70), '71,1,0', '72,9,0,4,5,6,7', boot, ...rows(5)].join('\n'));
  assert.equal(p.ended, false); assert.equal(p.bad, 2); assert.equal(p.short, 1);
  assert.equal(p.recordings.length, 1);
});
test('accepts serial monitor timestamps', () => {
  assert.equal(parseCsv(rows(60).map(r => '12:01:02.123 -> ' + r).join('\n')).recordings[0].t.length, 60);
});
test('counts events, sleep and rate', () => {
  const f = t => t < 600 ? 0 : (t >= 1000 && t < 1012) || (t >= 3000 && t < 3005) ? 3 : 1;
  const [d] = parseCsv(rows(4200, f).join('\n')).recordings, s = summarize(d);
  assert.deepEqual(findEvents(d).map(e => [e.start, e.seconds]), [[1000, 12], [3000, 5]]);
  assert.equal(s.sleep, 3600); assert.equal(s.perHour, 2); assert.equal(s.longest, 12); assert.equal(s.snore, 2);
  assert.deepEqual(s.hours.map(h => h.events), [2, 0]);
});
test('no hourly rate from under 30 minutes of sleep', () => {
  assert.equal(summarize(parseCsv(rows(1000).join('\n')).recordings[0]).perHour, null);
});
test('a longer dump of the same power-on keeps its identity', () => {
  const id = (n, seed) => fingerprint(parseCsv(rows(n, () => 1, seed).join('\n')).recordings[0]);
  assert.equal(id(100), id(500)); assert.notEqual(id(100), id(100, 1));
});
test('export round-trips', () => {
  const d = demoData();
  assert.deepEqual(parseCsv(toCsv(d)).recordings[0], d);
});
test('real time from a clock line', () => {
  const p = parseCsv([HEADER, boot, ...rows(70), '# clock t=50 epoch=1766700050', ...rows(80).slice(70)].join('\n'));
  assert.deepEqual(p.starts, [1766700000000]); assert.equal(p.recordings[0].t.length, 80);
});
