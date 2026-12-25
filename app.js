import * as P from './parser.js';
import * as store from './store.js';
import { h, ltr, say, hm, hms, pad, stat, settingField } from './ui.js';
import { SETTINGS, DEFAULTS } from './settings.js';
import { breathing, matchMarkers } from './analyze.js';
import { makeBackup, readBackup } from './backup.js';
import { storageNotice } from './notice.js';
import { devicePage } from './devicepage.js';
import { drawCharts, timeAt, STATES } from './charts.js';

const main = document.querySelector('main');
const picker = document.querySelector('#file');
const POSTURES = ['X+', 'X−', 'Y+', 'Y−', 'Z+', 'Z−'];
let redraw = null, keepStatus = false; // keepStatus: import results outlive the move to the new recording

const localInput = ms => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
// `start` is the time at t = 0, when the logger was switched on. One power-on can span several recordings.
const timeText = (rec, t) => rec.start == null ? hms(t)
  : new Date(rec.start + t * 1000).toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const begins = rec => rec.start + (rec.summary.first ?? 0) * 1000;
const title = rec => rec.demo ? 'נתוני הדגמה' : rec.start == null ? 'הקלטה ללא תאריך'
  : new Date(begins(rec)).toLocaleDateString('he-IL', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
const rate = s => s.perHour == null ? '—' : s.perHour.toFixed(1);

function download(name, text, type) {
  const url = URL.createObjectURL(text instanceof Blob ? text : new Blob([text], { type }));
  h('a', { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

async function save(data, meta = {}) {
  const fp = P.fingerprint(data);
  const old = meta.demo ? await store.get('demo') : (await store.all()).find(m => m.fp === fp || m.id === meta.id);
  if (old && old.summary.seconds >= data.t.length) return { id: old.id, result: 'same' };
  const m = { id: meta.demo ? 'demo' : fp, start: null, notes: '', added: Date.now(), ...meta,
    ...(old && { id: old.id, start: old.start ?? meta.start ?? null, notes: old.notes || meta.notes || '', added: old.added }),
    fp, changed: Date.now(), summary: P.summarize(data) };
  await store.put(m, data);
  return { id: m.id, result: old ? 'updated' : 'new' };
}

async function importCsv(name, text, meta = {}) {
  const lines = [], fresh = [], count = { new: 0, updated: 0, same: 0 };
  const p = P.parseCsv(text);
  if (!p.recordings.length) return { fresh, lines: [`${name}: לא נמצאה הקלטה של דקה או יותר. צריך את הפלט של פקודת d מהמכשיר.`] };
  for (const [i, data] of p.recordings.entries()) {
    const r = await save(data, { ...meta, start: p.starts[i] });
    count[r.result]++;
    if (r.result === 'new') fresh.push(r.id);
  }
  lines.push(`${name}: ${count.new} חדשות, ${count.updated} עודכנו, ${count.same} כבר שמורות.`);
  if (!p.ended) lines.push('הקובץ נקטע לפני הסוף (חסרה השורה ‎# end‎). ייתכן שחסרים נתונים.');
  if (p.bad) lines.push(`דילגתי על ${p.bad} שורות פגומות.`);
  if (p.short) lines.push(`דילגתי על ${p.short} הדלקות קצרות מדקה.`);
  return { fresh, lines, ended: p.ended };
}

async function importFiles(files) {
  const lines = [], fresh = [];
  for (const file of files) {
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (bytes[0] === 123) { // "{": a backup
        const b = readBackup(bytes), count = { new: 0, updated: 0, same: 0 };
        for (const { meta, data } of b.recordings) count[(await save(data, meta)).result]++;
        for (const at of b.markers) if (Number.isFinite(at)) await store.addMarker(at);
        lines.push(`${file.name}: שוחזרו ${count.new + count.updated} הקלטות, ${count.same} כבר היו שמורות.`);
        continue;
      }
      const text = new TextDecoder().decode(bytes);
      const r = await importCsv(file.name, text);
      lines.push(...r.lines); fresh.push(...r.fresh);
    } catch (e) {
      lines.push(`${file.name}: הייבוא נכשל (${e.message}).`);
    }
  }
  navigator.storage?.persist?.();
  if (fresh.length === 1 && location.hash !== '#' + fresh[0]) { keepStatus = true; location.hash = fresh[0]; }
  else await render();
  say(lines.join('\n'));
}

function markerButton() {
  return h('section', { className: 'marker' },
    h('button', { onclick: async () => {
      const at = Date.now();
      await store.addMarker(at);
      say(`נשמר סימון ב-${new Date(at).toLocaleTimeString('he-IL')}.`, true);
    } }, 'שמעתי הפסקת נשימה'),
    h('p', { className: 'hint' }, 'נשמר עם השעה, גם בלי חיבור למכשיר. אם הכלב נחנק, קודם תעיר אותו.'));
}

async function backup(real) {
  const items = [];
  for (const meta of real) items.push({ meta, data: await store.getData(meta.id) });
  const at = Date.now();
  download(`onyx-backup-${localInput(at).slice(0, 10)}.onyx`, makeBackup(items, (await store.markers()).map(m => m.at)));
  await store.setKv('backup', at);
  render();
}

async function home() {
  const recs = (await store.all()).sort((a, b) => (b.start == null ? b.added : begins(b)) - (a.start == null ? a.added : begins(a)));
  const real = recs.filter(r => !r.demo);
  const pick = () => picker.click();
  const demo = async () => { await save(P.demoData(), { demo: true }); location.hash = 'demo'; };
  const last = await store.getKv('backup') ?? 0, unsaved = real.filter(r => (r.changed ?? r.added) > last).length;
  const notice = await storageNotice();
  if (!recs.length) return [notice, h('section', { className: 'empty' },
    h('h2', {}, 'עוד אין הקלטות'),
    h('p', {}, 'התחבר למכשיר כדי לפרוק ממנו הקלטות, או פתח קובץ שנשמר.'),
    h('button', { className: 'primary', onclick: () => { location.hash = 'device'; } }, 'חיבור למכשיר'),
    h('button', { onclick: pick }, 'פתיחת קובץ'),
    h('button', { onclick: demo }, 'הצגת נתוני הדגמה'),
    h('details', {}, h('summary', {}, 'איך משיגים קובץ בלי Bluetooth?'), h('ol', {},
      h('li', {}, 'חבר את המכשיר למחשב ב-USB ופתח מסוף סריאלי במהירות 115200.'),
      h('li', {}, 'שלח את הפקודה ', ltr('d'), ' עם Enter וחכה לשורה ', ltr('# end'), '.'),
      h('li', {}, 'שמור את כל הפלט כקובץ ', ltr('.csv'), ' והעבר אותו לטלפון.')))), markerButton()];
  return [
    notice,
    h('div', { className: 'bar' }, h('h2', {}, 'הקלטות'), h('button', { className: 'primary', onclick: pick }, 'פתיחת קובץ')),
    h('ul', { className: 'list' }, recs.map(r => h('li', {}, h('a', { href: '#' + r.id },
      h('strong', {}, title(r)),
      h('span', {}, 'שינה ', ltr(hm(r.summary.sleep)), ` · ${r.summary.events} אירועים · `, ltr(rate(r.summary)), ' לשעה'))))),
    markerButton(),
    comparison(recs),
    real.length ? h('section', {}, h('h2', {}, 'גיבוי'),
      h('p', { className: unsaved ? 'note' : '' }, unsaved ? `${unsaved} הקלטות עוד לא בגיבוי. ` : 'הכול מגובה. ',
        'אחרי פריקה, העותק היחיד נמצא בדפדפן הזה, והוא נמחק אם מנקים את נתוני הדפדפן. שמור את קובץ הגיבוי מחוץ לדפדפן. "פתיחת קובץ" משחזרת אותו.'),
      h('button', { className: unsaved ? 'primary' : '', onclick: () => backup(real) }, 'הורדת גיבוי')) : null,
  ];
}

function comparison(recs) {
  const rows = recs.filter(r => r.summary.perHour != null).reverse(); // oldest first
  if (rows.length < 2) return null;
  const max = Math.max(...rows.map(r => r.summary.perHour), 1);
  return h('section', {}, h('h2', {}, 'השוואה: אירועים לשעת שינה'),
    h('p', { className: 'hint' }, 'ההשוואה הוגנת רק בין הקלטות עם אותן הגדרות במכשיר.'),
    h('table', { className: 'compare' }, h('tbody', {}, rows.map(r => {
      const bar = h('span', { className: 'hbar' });
      bar.style.width = `${r.summary.perHour / max * 100}%`;
      return h('tr', {}, h('th', {}, r.demo ? 'הדגמה' : r.start == null ? 'ללא תאריך' : new Date(begins(r)).toLocaleDateString('he-IL', { day: 'numeric', month: 'numeric' })),
        h('td', { className: 'track' }, bar), h('td', {}, ltr(rate(r.summary))));
    }))));
}

// Shows how other thresholds would have marked this recording. Changes nothing.
function preview(rec, data) {
  const out = h('div', { role: 'status' });
  const fields = SETTINGS.filter(x => x.preview).map(x => settingField(x, DEFAULTS[x.key], 'pre-' + x.key));
  const update = () => {
    const cfg = {};
    for (const f of fields) { const v = f.read(); if (v == null) { out.replaceChildren(h('p', {}, 'יש ערך מחוץ לטווח.')); return; } cfg[f.key] = v; }
    const a = rec.summary, b = P.summarize({ ...data, wave: undefined, state: P.classify(data, cfg) });
    const row = (name, f) => h('tr', {}, h('th', {}, name), h('td', {}, ltr(f(a))), h('td', {}, ltr(f(b))));
    out.replaceChildren(h('table', {}, h('thead', {}, h('tr', {}, ['', 'בהקלטה', 'עם הספים האלה'].map(x => h('th', {}, x)))),
      h('tbody', {}, row('אירועים', x => String(x.events)), row('אירועים לשעה', rate), row('זמן שינה', x => hm(x.sleep)))));
  };
  fields.forEach(f => f.input.addEventListener('input', update));
  update();
  return h('details', {}, h('summary', {}, 'ניסוי ספים אחרים'),
    h('p', { className: 'hint' }, 'חישוב מחדש על ההקלטה הזו בלבד. ההגדרות במכשיר לא משתנות.'),
    h('div', { className: 'fields' }, fields.map(f => f.el)), out);
}

function detail(rec, data, allMarkers) {
  const breath = breathing(data), d = { ...data, bpm: breath?.bpm, signal: breath?.signal };
  const s = rec.summary, events = P.findEvents(d);
  const first = d.t[0], last = Math.max(d.t[d.t.length - 1], first + 1);
  const marks = rec.start == null || rec.demo ? [] : matchMarkers(allMarkers.filter(m => m.at >= rec.start + first * 1000 && m.at <= rec.start + last * 1000 + 30000), rec.start, events, breath?.pauses);
  let view = [first, last], cursor = null;
  const readout = h('p', { className: 'readout' });
  const charts = h('div', { className: 'charts' });
  const clock = {
    get offset() {
      if (rec.start == null) return 0;
      const b = new Date(rec.start);
      return b.getHours() * 3600 + b.getMinutes() * 60 + b.getSeconds();
    },
    label: (t, secs) => { const x = timeText(rec, t); return secs ? x : x.replace(/:\d\d$/, ''); },
  };
  const paint = () => {
    drawCharts(charts, d, view, clock, cursor, marks.map(m => m.t));
    if (cursor == null) { readout.textContent = 'גע בגרף כדי לראות ערכים.'; return; }
    const i = Math.min(d.t.length - 1, P.lowerBound(d.t, Math.round(cursor)));
    readout.replaceChildren(ltr(timeText(rec, d.t[i])), ` · ${STATES[d.state[i]]} · תנועה `, ltr(`${d.motion[i]}`),
      ' · נשימה ', ltr((d.resp[i] / 10).toFixed(1)), ' · נחירה ', ltr((d.snore[i] / 10).toFixed(1)), ' ', ltr('mg'),
      ...(d.wave ? [' · קול ', ltr(`${d.sound[i]} dB`), ...(Number.isNaN(d.bpm[i]) ? [] : [' · ', ltr(d.bpm[i].toFixed(0)), ' נשימות לדקה'])] : []));
  };
  const setView = (mid, span) => {
    span = Math.min(last - first, Math.max(60, span));
    const a = Math.max(first, Math.min(last - span, mid - span / 2));
    view = [a, a + span];
    paint();
  };
  const move = (zoom, shift) => () => {
    const span = view[1] - view[0];
    const mid = zoom < 1 && cursor >= view[0] && cursor <= view[1] && cursor != null ? cursor : (view[0] + view[1]) / 2;
    setView(mid + shift * span, span * zoom);
  };
  for (const [kind, name] of [['state', 'מצב'], ...(d.wave ? [['wave', 'גל הנשימה (mg)'], ['bpm', 'נשימות לדקה']] : []), ['resp', 'נשימה, ממוצע (mg)'], ['snore', 'נחירה, שיא (mg)'], ...(d.wave ? [['sound', 'עוצמת קול, שיא (dB)']] : []), ['motion', 'תנועה, שיא (mg)']]) {
    const c = h('canvas', { role: 'img', 'aria-label': `${name}. הנתונים מופיעים גם בטבלאות בהמשך.` });
    c.dataset.kind = kind;
    const track = e => { cursor = timeAt(c, e.clientX, view); paint(); };
    c.addEventListener('pointerdown', track);
    c.addEventListener('pointermove', e => { if (e.pointerType === 'mouse' || e.buttons) track(e); });
    charts.append(h('h3', {}, name), c);
  }
  redraw = paint;
  const when = h('input', { type: 'datetime-local', id: 'when', value: rec.start == null ? '' : localInput(rec.start + first * 1000),
    onchange: async e => {
      const ms = e.target.value ? new Date(e.target.value).getTime() : null;
      rec.start = Number.isFinite(ms) ? ms - first * 1000 : null;
      await store.putMeta(rec); render(); say('השעה נשמרה.', true);
    } });
  const notes = h('textarea', { id: 'notes', rows: 3, value: rec.notes,
    onchange: async e => { rec.notes = e.target.value; await store.putMeta(rec); say('ההערות נשמרו.', true); } });
  const evList = h('div'), PAGE = 50;
  let shown = 0;
  const more = h('button', { onclick: () => addEvents() }, 'הצגת עוד');
  const body = h('tbody');
  const addEvents = () => {
    for (const e of events.slice(shown, shown + PAGE)) body.append(h('tr', {},
      h('td', {}, h('button', { className: 'link', onclick: () => {
        cursor = e.start; setView((e.start + e.end) / 2, 300);
        charts.scrollIntoView({ block: 'start' });
      } }, ltr(timeText(rec, e.start)))),
      h('td', {}, `${e.seconds} שנ׳`), h('td', {}, ltr(POSTURES[e.posture])), h('td', {}, e.flags & 2 ? 'רטט' : e.flags & 1 ? 'היה רוטט' : '—')));
    shown += PAGE;
    more.hidden = shown >= events.length;
  };
  addEvents();
  evList.append(events.length ? h('table', {}, h('thead', {}, h('tr', {}, ['שעה', 'משך הסימון', 'תנוחה', 'רטט'].map(x => h('th', {}, x)))), body)
    : h('p', {}, 'לא סומנו אירועים בהקלטה הזו.'), more);

  return [
    h('a', { href: '#', className: 'back' }, 'כל ההקלטות'),
    h('h2', {}, title(rec)),
    rec.demo ? h('p', { className: 'note' }, 'אלה נתונים מומצאים להדגמה, לא הקלטה אמיתית.') : null,
    h('label', { htmlFor: 'when' }, 'מתי ההקלטה התחילה?'), when,
    rec.start == null ? h('p', { className: 'hint' }, 'השעה לא ידועה. עד שתמלא, הזמנים נספרים מרגע ההדלקה.') : null,
    h('dl', { className: 'stats' },
      stat('אירועים לשעת שינה', rate(s)), stat('אירועים', String(s.events)),
      stat('זמן שינה', hm(s.sleep)), stat('זמן הקלטה', hm(s.seconds)),
      stat('הסימון הארוך', s.events ? `${s.longest}s` : '—'), stat('נחירה ממוצעת', s.snore == null ? '—' : `${s.snore.toFixed(1)} mg`),
      ...(d.wave ? [stat('נשימות לדקה בשינה', s.bpm == null ? '—' : s.bpm.toFixed(0)), stat('הפסקות לפי הגל', String(s.pauses)),
        stat('סוללה בסוף', `${(d.batt.at(-1) / 1000).toFixed(2)} V`)] : [])),
    rec.lost ? h('p', { className: 'note' }, `חסרות ${hm(rec.lost)} שעות: זיכרון המכשיר היה מלא וההקלטה נעצרה.`) : null,
    d.wave && d.batt.at(-1) < 3500 ? h('p', { className: 'note' }, 'הסוללה הייתה חלשה בסוף, וייתכן שההקלטה נעצרה בגללה.') : null,
    h('p', { className: 'note' }, 'אירוע הוא 8 שניות או יותר שבהן החיישן כמעט לא קלט תנועת נשימה. הספים עוד לא כוילו: המכשיר יכול לפספס חסימה או לסמן אירוע שווא. זו לא אבחנה ולא אזעקה.', d.wave ? ' "הפסקות לפי הגל" הוא חישוב נפרד וניסיוני: ירידה חדה של גל הנשימה ל-8 שניות או יותר.' : ''),
    h('div', { className: 'tools', dir: 'ltr' },
      h('button', { onclick: move(1, -0.5), 'aria-label': 'אחורה בזמן' }, '←'),
      h('button', { onclick: move(0.4, 0), 'aria-label': 'הגדלה' }, '+'),
      h('button', { onclick: move(2.5, 0), 'aria-label': 'הקטנה' }, '−'),
      h('button', { onclick: move(1, 0.5), 'aria-label': 'קדימה בזמן' }, '→'),
      h('button', { onclick: () => { cursor = null; setView(0, Infinity); } }, 'הכול')),
    readout, charts,
    h('section', {}, h('h2', {}, 'אירועים'), events.length ? h('p', { className: 'hint' }, 'הסימון מתחיל אחרי 8 שניות שקט, והמשך נספר משם. לחיצה על שעה מציגה אותה בגרף.') : null, evList),
    marks.length ? h('section', {}, h('h2', {}, 'הסימונים שלך'),
      h('p', { className: 'hint' }, 'האם המכשיר סימן משהו סביב הזמן שלחצת.'),
      h('table', {}, h('thead', {}, h('tr', {}, ['שעה', 'אירוע במכשיר', 'הפסקה לפי הגל', ''].map(x => h('th', {}, x)))),
        h('tbody', {}, marks.map(m => h('tr', {},
          h('td', {}, h('button', { className: 'link', onclick: () => { cursor = m.t; setView(m.t, 300); charts.scrollIntoView({ block: 'start' }); } }, ltr(timeText(rec, m.t)))),
          h('td', {}, m.event ? 'כן' : 'לא'), h('td', {}, m.pause == null ? '—' : m.pause ? 'כן' : 'לא'),
          h('td', {}, h('button', { className: 'link', onclick: async () => { if (confirm('למחוק את הסימון?')) { await store.removeMarker(m.at); render(); } } }, 'מחיקה'))))))) : null,
    breath?.pauses.length ? h('details', {}, h('summary', {}, 'הפסקות לפי גל הנשימה'), h('table', {},
      h('thead', {}, h('tr', {}, ['שעה', 'משך'].map(x => h('th', {}, x)))),
      h('tbody', {}, breath.pauses.map(p => h('tr', {}, h('td', {}, h('button', { className: 'link', onclick: () => {
        cursor = p.start; setView((p.start + p.end) / 2, 180); charts.scrollIntoView({ block: 'start' });
      } }, ltr(timeText(rec, p.start)))), h('td', {}, `${p.seconds} שנ׳`)))))) : null,
    preview(rec, d),
    h('details', {}, h('summary', {}, 'סיכום לפי שעה'), h('table', {},
      h('thead', {}, h('tr', {}, ['משעה', 'דקות שינה', 'אירועים', 'נחירה (mg)'].map(x => h('th', {}, x)))),
      h('tbody', {}, s.hours.map(r => h('tr', {}, h('td', {}, ltr(timeText(rec, r.from))), h('td', {}, String(Math.round(r.sleep / 60))),
        h('td', {}, String(r.events)), h('td', {}, r.sleep ? (r.snoreSum / r.sleep / 10).toFixed(1) : '—')))))),
    h('details', {}, h('summary', {}, 'זמן שינה לפי תנוחה'),
      h('p', {}, 'התנוחה היא הציר של המכשיר שפונה בכיוון הכבידה, ולא צד בגוף.'),
      h('table', {}, h('tbody', {}, s.posture.map((v, k) => v ? h('tr', {}, h('th', {}, ltr(POSTURES[k])),
        h('td', {}, ltr(hm(v))), h('td', {}, `${Math.round(v / s.sleep * 100)}%`)) : null)))),
    h('label', { htmlFor: 'notes' }, 'הערות'), notes,
    h('div', { className: 'bar' },
      h('button', { onclick: () => download(`onyx-${rec.start == null ? rec.id : localInput(begins(rec)).slice(0, 10)}.csv`, P.toCsv(d), 'text/csv') }, 'הורדת CSV'),
      h('button', { className: 'danger', onclick: async () => {
        if (!confirm('למחוק את ההקלטה מהמכשיר הזה? אי אפשר לבטל.')) return;
        await store.remove(rec.id); location.hash = ''; 
      } }, 'מחיקת ההקלטה')),
  ];
}

async function render() {
  redraw = null;
  const id = location.hash.slice(1);
  try {
    const onDevice = id === 'device';
    const rec = !onDevice && id && await store.get(id);
    const nodes = onDevice ? devicePage({ rerender: () => { if (location.hash === '#device') render(); }, notice: await storageNotice(false), markerButton, setRedraw: f => { redraw = f; } })
      : rec ? detail(rec, await store.getData(rec.id), await store.markers()) : await home();
    document.querySelectorAll('nav a').forEach(a => a.toggleAttribute('aria-current', (a.hash === '#device') === onDevice));
    main.replaceChildren(...nodes.filter(Boolean));
    redraw?.();
  } catch (e) {
    say(`לא ניתן לפתוח את האחסון של הדפדפן (${e?.message ?? e}). נסה מחוץ למצב גלישה פרטית.`);
  }
}

picker.addEventListener('change', async () => {
  const files = [...picker.files];
  picker.value = '';
  if (files.length) { say('קורא את הקובץ…'); await importFiles(files); }
});
addEventListener('hashchange', () => { if (!keepStatus) say(''); keepStatus = false; scrollTo(0, 0); render(); });
addEventListener('resize', () => redraw?.());
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => redraw?.());
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
render();
