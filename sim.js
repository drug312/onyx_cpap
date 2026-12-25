// A pretend device that speaks PROTOCOL.md, for trying the page and for tests.
import { demoData, rowAt, BOOT } from './parser.js';
import { DEFAULTS, checkSetting } from './settings.js';
import { parsePairs } from './device.js';
import { encode, toBase64 } from './records.js';

const PER_SECTOR = 85;
export function simTransport({ chunk = 180, data = demoData(), capacity = 43520 } = {}) {
  let cfg = { ...DEFAULTS }, live = null, log = 1, buf = '', epoch = 0, first = 0, closed = false;
  const last = data.t.at(-1);
  let up = last;
  const recs = [encode({ state: BOOT, t: 0 })];
  for (let i = 0; i < data.t.length; i++) recs.push(encode(rowAt(data, i)));
  const tr = { close() { closed = true; clearInterval(live); }, recs };
  const send = text => { // split mid-line, as Bluetooth does
    for (let k = 0; k < text.length && !closed; k += chunk) tr.onData?.(text.slice(k, k + chunk));
  };
  const pairs = o => Object.entries(o).map(([k, v]) => `${k}=${v}`).join(' ');
  const handlers = {
    hello: () => '#hello proto=2 fw=sim board=sim log=demo\n',
    time: ([s]) => { epoch = Number(s) - up; return ''; },
    get: () => `#cfg ${pairs(cfg)}\n`,
    status: () => `#status ${pairs({ t: up, state: 1, batt_mv: 3910, first, next: recs.length, room: capacity - (recs.length - first), capacity, foreign: 0,
      boot: 0, epoch, log, live: live ? 1 : 0, imu: 1 })}\n`,
    set: args => {
      const v = parsePairs(args.join(' '));
      for (const [k, x] of Object.entries(v)) if (!checkSetting(k, x)) throw new Error('range');
      cfg = { ...cfg, ...v }; return '';
    },
    defaults: () => { cfg = { ...DEFAULTS }; return ''; },
    log: ([v]) => { log = Number(v); return ''; },
    live: ([v]) => {
      clearInterval(live); live = null;
      if (v === '1') live = setInterval(() => {
        const r = { ...rowAt(data, (2400 + up - last) % data.t.length), t: ++up };
        if (log) recs.push(encode(r));
        send(`#live ${[r.t, r.state, r.flags, r.posture, r.motion, r.resp, r.snore, r.sound].join(',')}\n`);
      }, 1000);
      return '';
    },
    read: ([from, n]) => {
      from = Number(from); n = Number(n);
      if (from < first || from >= recs.length || !n) throw new Error('range');
      let out = '';
      for (let i = from; i < Math.min(recs.length, from + n); i++) out += `r ${i} ${toBase64(recs[i])}\n`;
      return out;
    },
    free: ([to]) => {
      if (Number(to) > recs.length) throw new Error('range');
      first = Math.max(first, Math.floor(Math.min(Number(to), recs.length - 1) / PER_SECTOR) * PER_SECTOR);
      return '';
    },
    wipe: () => { first = recs.length; return ''; },
    motor: () => '',
    pin: () => '#pin 012345\n',
  };
  tr.write = async text => {
    buf += text;
    const lines = buf.split('\n'); buf = lines.pop();
    for (const l of lines) {
      const [name, ...args] = l.trim().split(' ');
      let out;
      try { out = handlers[name] ? handlers[name](args) + `#ok ${name}\n` : `#err ${name} unknown\n`; }
      catch (e) { out = `#err ${name} ${e.message}\n`; }
      setTimeout(() => send(out), 1);
    }
  };
  return tr;
}
