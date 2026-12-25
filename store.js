// Recordings live only in this browser (IndexedDB). Nothing is uploaded.
// Samples are kept apart from the short descriptions, so that the list opens quickly.
import { concat, pack, summarize, fingerprint } from './parser.js';
let dbp;
const open = () => dbp ??= new Promise((ok, no) => {
  const r = indexedDB.open('onyx', 2);
  r.onupgradeneeded = e => {
    const db = r.result;
    db.createObjectStore('meta', { keyPath: 'id' });
    db.createObjectStore('data');
    db.createObjectStore('markers', { keyPath: 'at' });
    db.createObjectStore('kv');
    if (e.oldVersion === 1) { // first release kept everything in one place
      const tx = r.transaction;
      tx.objectStore('recordings').openCursor().onsuccess = ev => {
        const c = ev.target.result;
        if (!c) { db.deleteObjectStore('recordings'); return; }
        const { data, ...meta } = c.value;
        tx.objectStore('meta').put({ ...meta, fp: fingerprint(data), summary: summarize(data) });
        tx.objectStore('data').put(data, meta.id);
        c.continue();
      };
    }
  };
  r.onsuccess = () => { r.result.onversionchange = () => r.result.close(); ok(r.result); };
  r.onerror = () => no(r.error);
  r.onblocked = () => no(new Error('סגור לשוניות אחרות של האפליקציה ונסה שוב'));
});
const wait = req => new Promise((ok, no) => { req.onsuccess = () => ok(req.result); req.onerror = () => no(req.error); });
async function run(mode, names, fn) {
  const tx = (await open()).transaction(names, mode, { durability: 'strict' });
  const done = new Promise((ok, no) => { tx.oncomplete = ok; tx.onerror = tx.onabort = () => no(tx.error ?? new Error('השמירה נכשלה')); });
  done.catch(() => {}); // reported below
  let out;
  try { out = await fn(n => tx.objectStore(n)); } catch (e) { try { tx.abort(); } catch { /* already over */ } throw e; }
  await done;
  return out;
}
export const all = () => run('readonly', ['meta'], s => wait(s('meta').getAll()));
export const get = id => run('readonly', ['meta'], s => wait(s('meta').get(id)));
export const getData = id => run('readonly', ['data'], s => wait(s('data').get(id)));
export const putMeta = m => run('readwrite', ['meta'], s => wait(s('meta').put(m)));
export const put = (m, data) => run('readwrite', ['meta', 'data'], async s => { s('data').put(data, m.id); await wait(s('meta').put(m)); });
export const remove = id => run('readwrite', ['meta', 'data'], async s => { s('data').delete(id); await wait(s('meta').delete(id)); });
export const markers = () => run('readonly', ['markers'], s => wait(s('markers').getAll()));
export const addMarker = at => run('readwrite', ['markers'], s => wait(s('markers').put({ at })));
export const removeMarker = at => run('readwrite', ['markers'], s => wait(s('markers').delete(at)));
export const getKv = k => run('readonly', ['kv'], s => wait(s('kv').get(k)));
export const setKv = (k, v) => run('readwrite', ['kv'], s => wait(s('kv').put(v, k)));
export const getSync = log => getKv('sync-' + log);

// One transaction for samples and sync position: either both are saved or neither.
export const commit = ({ state, parts, starts }, { demo }) => run('readwrite', ['meta', 'data', 'kv'], async s => {
  for (const p of parts) {
    const [meta, old] = await Promise.all([wait(s('meta').get(p.id)), wait(s('data').get(p.id))]);
    const data = old ? concat(old, pack(p.rows)) : pack(p.rows);
    s('data').put(data, p.id);
    s('meta').put({ notes: '', added: Date.now(), ...meta, id: p.id, boot: p.boot, start: p.start ?? meta?.start ?? null, demo,
      lost: (meta?.lost ?? 0) + p.lost, fp: fingerprint(data), changed: Date.now(), summary: summarize(data) });
  }
  if (Object.keys(starts).length) for (const m of await wait(s('meta').getAll()))
    if (m.start == null && starts[m.boot] != null) s('meta').put({ ...m, start: starts[m.boot] });
  await wait(s('kv').put(state, 'sync-' + state.log));
});
