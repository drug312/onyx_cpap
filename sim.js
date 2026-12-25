// A pretend device that speaks PROTOCOL.md, for trying the page and for tests.
import { demoData, toCsv, COLS } from './parser.js';
import { DEFAULTS, checkSetting } from './settings.js';
import { parsePairs } from './device.js';

export function simTransport({ chunk = 37 } = {}) {
  let cfg = { ...DEFAULTS }, live = null, log = 1, i = 2400, data = demoData(), buf = '', epoch = 0;
  const tr = { close() { clearInterval(live); } };
  const send = text => { // split mid-line, as Bluetooth does
    for (let k = 0; k < text.length; k += chunk) tr.onData?.(text.slice(k, k + chunk));
  };
  const pairs = o => Object.entries(o).map(([k, v]) => `${k}=${v}`).join(' ');
  const handlers = {
    hello: () => '#hello proto=1 fw=sim board=sim\n',
    time: ([s]) => { epoch = Number(s) - (data?.t.length ?? 0); return ''; },
    get: () => `#cfg ${pairs(cfg)}\n`,
    status: () => `#status ${pairs({ t: i, state: 1, batt_mv: 3910, records: data?.t.length ?? 0, capacity: 130560, log, live: live ? 1 : 0 })}\n`,
    set: args => {
      const v = parsePairs(args.join(' '));
      for (const [k, x] of Object.entries(v)) if (!checkSetting(k, x)) throw new Error('range ' + k);
      cfg = { ...cfg, ...v }; return '';
    },
    defaults: () => { cfg = { ...DEFAULTS }; return ''; },
    log: ([v]) => { log = Number(v); return ''; },
    live: ([v]) => {
      clearInterval(live); live = null;
      if (v === '1') { const d = demoData(); live = setInterval(() => { send(`#live ${COLS.map(c => d[c][i % d.t.length]).join(',')}\n`); i++; }, 1000); }
      return '';
    },
    dump: () => {
      if (!data) return '#dump records=0\n# end\n';
      const [head, ...rows] = toCsv(data).split('\n');
      return `#dump records=${data.t.length}\n${head}\n0,255,0,0,0,0,0\n# clock t=0 epoch=${epoch}\n${rows.join('\n')}\n`;
    },
    erase: () => { data = null; return ''; },
    motor: () => '',
  };
  tr.write = async text => {
    buf += text;
    const lines = buf.split('\n'); buf = lines.pop();
    for (const l of lines) {
      const [name, ...args] = l.trim().split(' ');
      let out;
      try { out = handlers[name] ? handlers[name](args) + `#ok ${name}\n` : `#err ${name} unknown\n`; }
      catch (e) { out = `#err ${name} ${e.message}\n`; }
      setTimeout(() => send(out), 20);
    }
  };
  return tr;
}
