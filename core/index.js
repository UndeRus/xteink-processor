// Публичный API ядра конвертера Xteink.
// Требования к окружению: браузерный DOM (DOMParser, document, canvas/OffscreenCanvas)
// и глобальный JSZip. Для архивов — libarchive worker (см. configure({ archiveWorkerUrl })).

export { configure, getConfig } from './config.js';
export { UserError, buildOutputName, safeFileName, extOf, baseName } from './util.js';
export { SUPPORTED, prepareBook, writeOutputs, convert } from './convert.js';
export {
  isBookName, collectFromDataTransfer, collectFromFileList, uniqueName,
  runBatch, buildBatchZip, totalSize,
} from './batch.js';
export { isArchiveName, listArchiveEntries, extractArchiveEntry, closeArchive } from './archive.js';
export { createMemoryStore, createIdbStore } from './store.js';
export { t, setLang, getLang, detectLang, addMessages, SUPPORTED_LANGS } from './i18n.js';
