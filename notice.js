// What the app last knew about the device's memory, and what to tell the user about it.
import { h, ltr, hm } from './ui.js';
import * as store from './store.js';
const NIGHT = 10 * 3600;

export const snapshot = s => ({ at: Date.now(), unsynced: s.next - s.first, room: s.room, foreign: s.foreign, log: s.log });
// Between connections, assume that the device kept recording.
export function storageState(d, now = Date.now()) {
  if (!d) return null;
  if (d.foreign) return { level: 'full', text: ['בזיכרון המכשיר יש נתונים מגרסה ישנה, ולכן ההקלטה לא מתחילה. שום דבר לא נמחק. שמור אותם אם צריך, ואז נקה את הזיכרון בלשונית "מכשיר".'] };
  const passed = d.log ? Math.min(d.room, Math.max(0, (now - d.at) / 1000)) : 0;
  const room = d.room - passed, unsynced = d.unsynced + passed, about = passed > 60 ? 'בערך ' : '';
  const left = ['במכשיר ', about, hm(unsynced), ' שעות שלא נפרקו, ונשאר מקום ל', about || '-', hm(room), ' שעות.'];
  if (room < 60) return { level: 'full', text: [about ? 'לפי ההערכה, ' : '', 'זיכרון המכשיר מלא וההקלטה נעצרה. שום דבר לא נמחק. צריך לפרוק כדי להמשיך להקליט.'] };
  if (room < NIGHT) return { level: 'warn', text: ['צריך לפרוק: המקום לא יספיק ללילה שלם. ', ...left] };
  if (unsynced > 900) return { level: 'info', text: left };
  return null;
}
export async function storageNotice(link = true) {
  const s = storageState(await store.getKv('device'));
  return s && h('div', { className: `notice ${s.level}`, role: s.level === 'info' ? 'note' : 'alert' }, h('p', {}, s.text),
    link ? h('a', { href: '#device' }, 'חיבור ופריקה') : null);
}
