// Пакетная конвертация: сбор файлів (в тому числе з вложенных папок),
// последовательная очередь (XTC-рендер прожорлив), статусы, отчёт об ошибках.
// Архивы (fb2.zip и прочие) раскрываются автоматически: каждая книга внутри
// становится отдельным элементом очереди. Результаты — в store (см. store.js),
// который передаёт вызывающий; без него — память на время пачки.
import { UserError, extOf } from './util.js';
import { isArchiveName, listArchiveEntries, extractArchiveEntry, closeArchive } from './archive.js';
import { prepareBook, writeOutputs, SUPPORTED } from './convert.js';
import { t } from './i18n.js';
import { createMemoryStore } from './store.js';

const BOOK_RE = new RegExp(`\\.(${SUPPORTED.join('|')})$`, 'i');
/** Всё, что стоит пытаться конвертировать в пачке (книги + архивы-исключения). */
export const isBookName = name => BOOK_RE.test(name || '');

// --- сбор файлов ---

/** Файлов ли объект из FileList? */
const fileItem = f => ({ file: f, path: f.webkitRelativePath || f.name, name: f.name });

/** Рекурсивный обход DataTransferItemList (файлы + вложенные папки). */
export async function collectFromDataTransfer(dataTransfer) {
  const out = [];
  const items = Array.from(dataTransfer.items || []);
  const entries = [];
  for (const it of items) {
    const entry = it.webkitGetAsEntry && it.webkitGetAsEntry();
    if (entry) entries.push(entry);
    else { const f = it.getAsFile(); if (f) out.push(fileItem(f)); }
  }
  for (const entry of entries) out.push(...await walkEntry(entry));
  const seen = new Set();
  return out.filter(it => {
    const k = `${it.path}\u0000${it.name}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

async function walkEntry(entry, dir = '') {
  const path = dir ? `${dir}/${entry.name}` : entry.name;
  if (entry.isFile) {
    const file = await new Promise((ok, err) => entry.file(ok, err));
    return [{ file, path, name: entry.name }];
  }
  if (entry.isDirectory) {
    const reader = entry.createReader();
    let batch = null;
    const files = [];
    do {
      batch = await new Promise((ok, err) => reader.readEntries(ok, err));
      for (const e of batch) files.push(...await walkEntry(e, path));
    } while (batch.length);
    return files;
  }
  return [];
}

/** Фильтр FileList: книги идут в очередь, архивы помечаются отдельно. */
export function collectFromFileList(list) {
  const items = [];
  for (const f of list) {
    if (isBookName(f.name) || isArchiveName(f.name)) items.push(fileItem(f));
  }
  return items;
}

// --- дедупликация имён файлов ---
export function uniqueName(name, used) {
  if (!used.has(name)) { used.add(name); return name; }
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  for (let n = 2; ; n++) {
    const cand = `${stem} (${n})${ext}`;
    if (!used.has(cand)) { used.add(cand); return cand; }
  }
}

// --- очередь ---

let uidSeq = 0; // уникальный ключ результата в хранилище

/** Рабочие функции раскапывания архивов — подменяются в тестах. */
const DEFAULT_ARCHIVES = {
  list: file => listArchiveEntries(file),
  extract: entry => extractArchiveEntry(entry),
  close: () => closeArchive(),
};

/**
 * @param {{file:File, name:string, path:string}[]} inputs
 * @param {{formats:string[], typography?:object, archives?:object, store?:object}} options
 * @param {{
 *   onUpdate?:(item:object, i:number)=>void,   // статус элемента изменился
 *   onProgress?:(done:number,total:number)=>void,
 *   isCancelled?:()=>boolean,
 *   onResult?:(output:object, blob:Blob, item:object)=>Promise<void>|void, // ошибка помечает книгу как упавшую
 * }} hooks
 * @returns {Promise<{done:number, failed:number, items:object[], failedInputs:object[], store:object}>}
 */
export async function runBatch(inputs, options = {}, hooks = {}) {
  hooks = { onUpdate() {}, onProgress() {}, isCancelled: () => false, ...hooks };
  const archives = options.archives || DEFAULT_ARCHIVES;
  const store = options.store || createMemoryStore();
  const toItem = (input) => ({
    input,
    file: input.file || null,
    name: input.name || (input.file && input.file.name) || '',
    path: input.path || input.name || '',
    state: 'pending',
    outputs: [],
    error: null,
    id: null,
  });
  const items = inputs.map(toItem);
  items.forEach((it, i) => hooks.onUpdate(snapshot(it), i));
  hooks.onProgress(0, items.length);

  let done = 0, failed = 0;
  const keep = options.keepResults !== false;
  const usedNames = await loadUsedNames(store);
  const meta = [];
  for (let idx = 0; idx < items.length; idx++) {
    const it = items[idx];
    if (hooks.isCancelled()) { it.state = 'skipped'; hooks.onUpdate(snapshot(it), idx); continue; }
    it.state = 'running';
    hooks.onUpdate(snapshot(it), idx);
    try {
      if (isArchiveName(it.name)) {
        if (!it.file) throw new UserError(t('err.archive.broken'));
        // Архив → каждая книга внутри становится своим элементом очереди
        const entries = await archives.list(it.file);
        if (!entries.length) throw new UserError(t('err.archive.none'));
        it.state = 'expanded';
        for (const entry of entries) {
          const file = await archives.extract(entry);
          items.push(toItem({
            file,
            name: entry.name || (entry.path && entry.path.split('/').pop()) || 'book',
            path: `${it.path}/${entry.name || 'book'}`,
          }));
          hooks.onUpdate(snapshot(items[items.length - 1]), items.length - 1);
        }
        hooks.onProgress(done, items.length);
      } else if (!it.file || !isBookName(it.name)) {
        it.state = 'unsupported'; it.error = t('err.unsupported', { ext: extOf(it.name) || '?' });
        hooks.onUpdate(snapshot(it), idx); continue;
      } else {
        const prepared = await prepareBook(it.file);
        const outs = await writeOutputs(prepared, it.file, { formats: options.formats, typography: options.typography || {} });
        prepared.book = null; prepared.chapters = null; // DOM отпускаем
        for (const o of outs) {
          const filename = uniqueName(o.filename, usedNames);
          const id = `r${(++uidSeq).toString(36)}-${it.path.replace(/[^\w.-]+/g, '_')}-${o.ext}`;
          const out = { id, ext: o.ext, filename, size: o.blob.size, chapters: o.chapters, hasCover: o.hasCover, pages: o.pages };
          if (hooks.onResult) {
            it.state = 'delivering';
            hooks.onUpdate(snapshot(it), idx);
            await hooks.onResult({ ...out }, o.blob, snapshot(it));
          }
          if (keep) await store.putResult(id, o.blob);
          it.outputs.push(out);
          meta.push({ id, filename, ext: o.ext, size: o.blob.size, book: it.path, state: 'ok' });
        }
        it.state = 'ok';
        await tick();
      }
    } catch (e) {
      failed++;
      it.state = 'error';
      it.error = e instanceof UserError ? e.message
        : `${(e && e.name) || 'Error'}: ${(e && e.message) || t('batch.item.failed')}`;
      console.error('batch item failed:', it.name, e);
    }
    if (isArchiveName(it.name)) await archives.close().catch(() => {});
    if (keep) await store.putMeta(meta);
    hooks.onUpdate(snapshot(it), idx);
    done++;
    hooks.onProgress(done, items.length);
    await tick();
  }
  const failedInputs = items.filter(it => it.state === 'error').map(it => it.input);
  return { done, failed, items: items.map(snapshot), failedInputs, store };
}

const tick = () => new Promise(r => setTimeout(r, 0));

function snapshot(it) {
  return {
    name: it.name, path: it.path, state: it.state,
    outputs: it.outputs.map(o => ({ ...o })), error: it.error,
  };
}

/** Имена, уже лежащие в хранилище (чтобы вторая пачка не переименовала всё в (2)). */
async function loadUsedNames(store) {
  const saved = await store.getMeta();
  return new Set((saved || []).map(m => m.filename));
}

// --- сборка zip ---

/** Zip «скачать всё»: epub уже deflate-жат сам, поэтому STORE без пересжатия.
 * @param {object[]} metaItems — [{id, filename, size, ...}]
 * @param {object} store — хранилище, куда пачка складывала результаты
 * @returns {Promise<{blob:Blob, count:number}>}
 */
export async function buildBatchZip(metaItems, store) {
  const JSZip = globalThis.JSZip;
  const zip = new JSZip();
  const used = new Set();
  let count = 0;
  for (const m of metaItems) {
    const blob = await store.getResult(m.id);
    if (!blob) continue;
    const name = uniqueName(m.filename, used);
    // Blob отдаём как байты: STORE не пересжимает, а jsdom-блобы JSZip не умеет читать напрямую
    const data = blob instanceof Uint8Array ? blob : new Uint8Array(await blob.arrayBuffer());
    zip.file(name, data, { compression: 'STORE', createFolders: false });
    count++;
  }
  const out = await zip.generateAsync({ type: 'blob', compression: 'STORE' });
  return { blob: out, count };
}

/** Суммарный размер готовых результатов, байты. */
export const totalSize = metaItems => metaItems.reduce((a, m) => a + (m.size || 0), 0);
