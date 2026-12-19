// Склад результатів пачки. Два варіанти з одним інтерфейсом:
//   createIdbStore()    — IndexedDB (Blob'и живуть на диску браузера), за недоступності — пам'ять;
//   createMemoryStore() — пам'ять у межах вкладки.
// Інтерфейс: putResult(id, blob), getResult(id), putMeta(items), getMeta(), clear(), usage().
// Схема IDB: store 'results' — { id → blob }; store 'meta' — масив елементів пачки під ключем 'batch'.

const DB = 'xteink.batch';
const VERSION = 1;
export const RESULTS = 'results';
export const META = 'meta';

async function estimateUsage() {
  try {
    if (typeof navigator !== 'undefined' && navigator.storage && navigator.storage.estimate) {
      const est = await navigator.storage.estimate();
      return { usage: est.usage || 0, quota: est.quota || 0 };
    }
  } catch { /* без оценщика */ }
  return null;
}

export function createMemoryStore() {
  let results = new Map();
  let meta = [];
  return {
    async putResult(id, blob) { results.set(id, blob); },
    async getResult(id) { return results.get(id) || null; },
    async putMeta(items) { meta = items; },
    async getMeta() { return meta; },
    async clear() { results = new Map(); meta = []; },
    usage: estimateUsage,
  };
}

const req = r => new Promise((resolve, reject) => {
  r.onsuccess = () => resolve(r.result);
  r.onerror = () => reject(r.error);
});

export function createIdbStore() {
  if (typeof indexedDB === 'undefined') return createMemoryStore();
  let dbPromise = null;

  function openDb() {
    if (!dbPromise) {
      dbPromise = new Promise((resolve, reject) => {
        const r = indexedDB.open(DB, VERSION);
        r.onupgradeneeded = () => {
          const db = r.result;
          if (!db.objectStoreNames.contains(RESULTS)) db.createObjectStore(RESULTS);
          if (!db.objectStoreNames.contains(META)) db.createObjectStore(META);
        };
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      });
    }
    return dbPromise;
  }

  /** Один прохід транзакції: fn(store) робить get/put/clear. */
  function op(storeName, mode, fn) {
    return openDb().then(db => new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, mode);
      const st = tx.objectStore(storeName);
      let result;
      try { result = fn(st); } catch (e) { reject(e); return; }
      tx.oncomplete = () => resolve(result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    }));
  }

  return {
    async putResult(id, blob) { await op(RESULTS, 'readwrite', st => { st.put(blob, id); }); },
    async getResult(id) { return (await op(RESULTS, 'readonly', st => req(st.get(id)))) || null; },
    async putMeta(items) { await op(META, 'readwrite', st => { st.put(items, 'batch'); }); },
    async getMeta() { return (await op(META, 'readonly', st => req(st.get('batch')))) || []; },
    async clear() {
      try {
        await op(RESULTS, 'readwrite', st => st.clear());
        await op(META, 'readwrite', st => st.clear());
      } catch { /* режем по живому */ }
    },
    usage: estimateUsage,
  };
}
