// Склад результатів пачки: IndexedDB (Blob'и живуть на диску браузера),
// за недоступності — пам'ять у межах вкладки. Один uid-простір: 'xteink.batch'.
// Схема: store 'results' — { id, blob }; store 'meta' — масив елементів пачки.

const DB = 'xteink.batch';
const VERSION = 1;
export const RESULTS = 'results';
export const META = 'meta';

let memory = null; // { results: Map<id,Blob>, meta: [] }
let dbPromise = null;

function useIdb() {
  return typeof indexedDB !== 'undefined';
}

function openDb() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB, VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(RESULTS)) db.createObjectStore(RESULTS);
        if (!db.objectStoreNames.contains(META)) db.createObjectStore(META);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return dbPromise;
}

function memoryInit() {
  if (!memory) memory = { results: new Map(), meta: [] };
}

/** Один прохід: fn(store) уряджене з get/put/delete — отримує запити через req. */
function op(storeName, mode, fn) {
  if (!useIdb()) return Promise.reject(new Error('no-idb'));
  return openDb().then(db => new Promise((resolve, reject) => {
    const t = db.transaction(storeName, mode);
    const st = t.objectStore(storeName);
    let result;
    try { result = fn(st); } catch (e) { reject(e); return; }
    t.oncomplete = () => resolve(result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  }));
}

const req = r => new Promise((resolve, reject) => {
  r.onsuccess = () => resolve(r.result);
  r.onerror = () => reject(r.error);
});

/** Сохранить blob результата. */
export async function putResult(id, blob) {
  if (!useIdb()) { memoryInit(); memory.results.set(id, blob); return; }
  await op(RESULTS, 'readwrite', st => { st.put(blob, id); });
}

/** Сохранить список меты пачки целиком. */
export async function putMeta(items) {
  if (!useIdb()) { memoryInit(); memory.meta = items; return; }
  await op(META, 'readwrite', st => { st.put(items, 'batch'); });
}

export async function getResult(id) {
  if (!useIdb()) { memoryInit(); return memory.results.get(id) || null; }
  return await op(RESULTS, 'readonly', st => req(st.get(id)));
}

export async function getMeta() {
  if (!useIdb()) { memoryInit(); return memory.meta; }
  return await op(META, 'readonly', st => req(st.get('batch')));
}

/** Полная очистка хранилища пачки. */
export async function clearStash() {
  memory = null; dbPromise = null;
  if (!useIdb()) return;
  try {
    await op(RESULTS, 'readwrite', st => st.clear());
    await op(META, 'readwrite', st => st.clear());
  } catch { /* режем по живому — память всё равно очищена */ }
}

/** Сколько занято (байты) в браузерном хранилище, если доступно. */
export async function storageUsage() {
  try {
    if (navigator.storage && navigator.storage.estimate) {
      const est = await navigator.storage.estimate();
      return { usage: est.usage || 0, quota: est.quota || 0 };
    }
  } catch { /* без оценщика */ }
  return null;
}
