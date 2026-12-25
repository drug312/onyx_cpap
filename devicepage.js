import { h, ltr, say, hm, stat, settingField } from './ui.js';
import { Device, bluetoothTransport, canBluetooth, serialTransport, canSerial } from './device.js';
import { sync } from './sync.js';
import * as store from './store.js';
import { snapshot, storageNotice } from './notice.js';
import { SETTINGS } from './settings.js';
import { drawCharts, STATES } from './charts.js';

const LIVE = ['t', 'state', 'flags', 'posture', 'motion', 'resp', 'snore', 'sound'];
const EVERY = 5 * 60e3;
let dev = null, sim = false, busy = false, live = null;
let syncing = false, lastSync = null, syncText = '', panel = null; // panel: the storage part now on the page

const remember = d => sim ? null : store.setKv('device', snapshot(d.status));
async function offload(d) {
  if (syncing || dev !== d || d.status.foreign) return;
  syncing = true; syncText = 'פורק…'; panel?.();
  let lock = null;
  try {
    lock = await navigator.wakeLock?.request('screen').catch(() => null);
    const r = await sync(d, store, { demo: sim, onProgress: p => { syncText = `פורק… ${Math.round(p * 100)}%`; panel?.(); } });
    lastSync = Date.now();
    syncText = r.saved ? `נשמרו ${hm(r.saved)} שעות בדפדפן, והמקום במכשיר מתפנה.` : 'אין נתונים חדשים.';
    if (r.damaged) syncText += ` ${r.damaged} רשומות פגומות דולגו.`;
    navigator.storage?.persist?.();
  } catch (e) { syncText = `הפריקה לא הושלמה: ${e.message}. מה שלא נשמר כאן נשאר במכשיר.`; }
  finally { lock?.release(); syncing = false; }
  if (d.open) { try { await d.refresh(); } catch { /* shown by onclose */ } await remember(d); }
  panel?.();
}
setInterval(() => { if (dev && Date.now() - (lastSync ?? 0) >= EVERY) offload(dev); }, 30e3);


export function devicePage({ rerender, notice, markerButton, setRedraw }) {
  const guard = fn => async () => {
    if (busy) return;
    busy = true; say('');
    try { await fn(); } catch (e) {
      if (e.name !== 'NotFoundError') say(`הפעולה לא הושלמה: ${e.message}`); // NotFoundError: chooser closed
    } finally { busy = false; }
  };
  const connect = kind => guard(async () => {
    say('מתחבר…');
    const simulated = kind === 'sim';
    const tr = simulated ? (await import('./sim.js')).simTransport() : kind === 'usb' ? await serialTransport() : await bluetoothTransport();
    const d = new Device(tr);
    try { await d.init(); } catch (e) { d.close(); throw e; }
    dev = d; sim = simulated; live = null; lastSync = null; syncText = '';
    await remember(d);
    d.onclose = () => { if (dev === d) { dev = null; live = null; say('המכשיר התנתק. ההקלטה במכשיר עצמו לא תלויה בחיבור.'); rerender(); } };
    say(''); rerender();
    offload(d); // runs on its own from here
  });

  panel = null;
  if (!dev) return [
    h('h2', {}, 'מכשיר'),
    notice,
    canBluetooth() ? h('p', {}, 'הדלק את המכשיר והחזק אותו ליד הטלפון.')
      : h('div', { className: 'note' }, h('p', {}, 'הדפדפן הזה לא תומך בחיבור Bluetooth.'),
        h('p', {}, 'באייפון: פתח את אותה כתובת בדפדפן עם Web Bluetooth, למשל Bluefy. באנדרואיד: Chrome.'),
        h('p', {}, 'כל דפדפן שומר הקלטות בנפרד. גיבוי מעביר אותן ביניהם.')),
    h('div', { className: 'empty' },
      canBluetooth() ? h('button', { className: 'primary', onclick: connect('bluetooth') }, 'חיבור למכשיר') : null,
      canSerial() ? h('button', { onclick: connect('usb') }, 'חיבור בכבל USB') : null,
      h('button', { onclick: connect('sim') }, 'ניסיון עם מכשיר מדומה')),
    markerButton(),
    h('p', { className: 'hint' }, 'החיבור דורש את הקושחה מהריפו. בפעם הראשונה הטלפון יבקש קוד: חבר את המכשיר למחשב, פתח שם את הדף הזה ב-Chrome ולחץ "חיבור בכבל USB". הקוד יופיע כאן.'),
  ];

  const s = dev.status, c = dev.config;
  const act = (label, fn, cls = '') => h('button', { className: cls, onclick: guard(fn) }, label);
  const reload = async () => { await dev.refresh(); await remember(dev); rerender(); };

  // live samples
  const readout = h('p', { className: 'readout' }), charts = h('div', { className: 'charts' });
  for (const [kind, name] of [['state', 'מצב'], ['resp', 'נשימה (mg)'], ['snore', 'נחירה (mg)'], ['sound', 'עוצמת קול (dB)'], ['motion', 'תנועה (mg)']]) {
    const cv = h('canvas', { role: 'img', 'aria-label': name });
    cv.dataset.kind = kind;
    charts.append(h('h3', {}, name), cv);
  }
  const paint = () => {
    charts.hidden = !live;
    if (!live) { readout.textContent = ''; return; }
    const n = live.t.length;
    if (!n) { readout.textContent = 'ממתין לדגימות…'; return; }
    const end = live.t[n - 1];
    drawCharts(charts, live, [end - 120, end], { offset: 86400 - end % 86400, label: t => `${Math.round(t - end)}s` }, null);
    readout.replaceChildren(STATES[live.state[n - 1]] ?? '', ' · תנועה ', ltr(String(live.motion[n - 1])),
      ' · נשימה ', ltr((live.resp[n - 1] / 10).toFixed(1)), ' · נחירה ', ltr((live.snore[n - 1] / 10).toFixed(1)), ' ', ltr('mg'));
  };
  setRedraw(paint);
  dev.onlive = row => {
    if (!live || row.length !== LIVE.length || !row.every(Number.isFinite) || row[1] > 3) return;
    if (live.t.length && row[0] <= live.t.at(-1)) LIVE.forEach(k => { live[k] = []; });
    LIVE.forEach((k, i) => { live[k].push(row[i]); if (live[k].length > 600) live[k].shift(); });
    if (charts.isConnected) paint();
  };

  const fields = SETTINGS.map(x => settingField(x, c[x.key], 'cfg-' + x.key));
  const vib = h('input', { type: 'checkbox', id: 'cfg-vib', checked: c.vib === 1 });
  const saveSettings = async () => {
    const values = { vib: vib.checked ? 1 : 0 };
    for (const f of fields) {
      const v = f.read();
      if (v == null) { f.input.focus(); say('יש ערך מחוץ לטווח.'); return; }
      values[f.key] = v;
    }
    if (values.vib && !c.vib && !confirm('להפעיל רטט בזמן אירוע? הספים לא כוילו, והמכשיר עלול לרטוט בלי סיבה או לא לרטוט כשצריך. כדאי קודם להשוות הקלטות לווידאו של השינה.')) return;
    await dev.set(values); rerender(); say('ההגדרות נשמרו במכשיר.', true);
  };
  const d = dev, storage = h('div');
  panel = async () => {
    const q = d.status, warn = sim ? null : await storageNotice(false);
    storage.replaceChildren(...[warn,
      h('dl', { className: 'stats' }, stat('ממתין לפריקה', hm(q.next - q.first)), stat('מקום פנוי', hm(q.room)),
        stat('פריקה אחרונה', lastSync ? new Date(lastSync).toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit' }) : '—')),
      h('p', { role: 'status' }, syncText)].filter(Boolean));
  };
  panel();

  return [
    h('div', { className: 'bar' }, h('h2', {}, 'מכשיר'), h('button', { onclick: () => dev?.close() }, 'ניתוק')),
    sim ? h('p', { className: 'note' }, 'זה מכשיר מדומה עם נתונים מומצאים.') : null,
    dev.pin ? h('p', { className: 'note' }, 'קוד החיבור לטלפון: ', h('strong', {}, ltr(dev.pin)), '. הטלפון מבקש אותו בחיבור הראשון.') : null,
    h('dl', { className: 'stats' },
      stat('מצב', STATES[s.state] ?? '—'), stat('סוללה', s.batt_mv ? `${(s.batt_mv / 1000).toFixed(2)} V` : '—'),
      stat('הקלטה', s.log ? 'פועלת' : 'עצורה')),
    s.imu === 0 ? h('p', { className: 'note' }, 'חיישן התנועה לא מגיב, ולכן לא נשמרות דגימות.') : null,
    h('section', {}, h('h2', {}, 'פריקה לדפדפן'),
      storage,
      h('div', { className: 'row' }, h('button', { className: 'primary', onclick: () => offload(d) }, 'פריקה עכשיו'),
        act('ניקוי כל הזיכרון', async () => {
          if (syncing) { say('פריקה פועלת. נסה שוב כשתסתיים.'); return; }
          await d.refresh();
          const left = d.status.foreign ? 'במכשיר יש נתונים מגרסה ישנה שהאפליקציה לא יכולה לקרוא. ' : d.status.next - d.status.first > 170 ? 'במכשיר יש נתונים שאולי לא נפרקו. ' : '';
          if (!confirm(left + 'למחוק את כל הזיכרון של המכשיר? אי אפשר לבטל.')) return;
          await d.request('wipe', undefined, 120000); await d.refresh(); await remember(d); rerender(); say('הזיכרון נוקה.', true);
        }, 'danger')),
      h('p', { className: 'hint' }, 'הפריקה מתחילה בחיבור וחוזרת כל 5 דקות, רק כשהדף פתוח והמסך דלוק. המכשיר ממשיך להקליט, ומפנה רק מה שכבר נשמר כאן.')),
    markerButton(),
    h('div', { className: 'row' },
      act('רענון', reload),
      act(s.log ? 'עצירת הקלטה' : 'התחלת הקלטה', async () => { await dev.request(`log ${s.log ? 0 : 1}`); await reload(); }),
      act('בדיקת מנוע', async () => { await dev.request('motor'); say('נשלח רטט קצר.', true); })),
    h('section', {}, h('div', { className: 'bar' }, h('h2', {}, 'דגימות חיות'),
      act(live ? 'עצירה' : 'הצגה', async () => {
        const on = !live;
        await dev.request(`live ${on ? 1 : 0}`);
        live = on ? Object.fromEntries(LIVE.map(k => [k, []])) : null;
        rerender();
      })), readout, charts),
    h('section', {}, h('h2', {}, 'הגדרות'), h('div', { className: 'fields' }, fields.map(f => f.el)),
      h('label', { className: 'check', htmlFor: 'cfg-vib' }, vib, 'רטט בזמן אירוע'),
      h('div', { className: 'row' }, act('שמירה במכשיר', saveSettings, 'primary'),
        act('חזרה לברירת מחדל', async () => {
          if (!confirm('להחזיר את כל ההגדרות לברירת המחדל? הרטט יכובה.')) return;
          await dev.request('defaults'); await reload();
        }))),
    h('p', { className: 'hint' }, 'קושחה ', ltr(String(dev.info.fw ?? '—')), ' · לוח ', ltr(String(dev.info.board ?? '—'))),
  ];
}
