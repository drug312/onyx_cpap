// Recordings live only in this browser (IndexedDB). Nothing is uploaded.
let dbp;
const open = () => dbp ??= new Promise((ok, no) => {
  const r = indexedDB.open('onyx', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('recordings', { keyPath: 'id' });
  r.onsuccess = () => ok(r.result);
  r.onerror = () => no(r.error);
});
async function run(mode, fn) {
  const tx = (await open()).transaction('recordings', mode);
  const req = fn(tx.objectStore('recordings'));
  return new Promise((ok, no) => {
    tx.oncomplete = () => ok(req.result);
    tx.onerror = tx.onabort = () => no(tx.error);
  });
}
export const all = () => run('readonly', s => s.getAll());
export const get = id => run('readonly', s => s.get(id));
export const put = rec => run('readwrite', s => s.put(rec));
export const remove = id => run('readwrite', s => s.delete(id));
