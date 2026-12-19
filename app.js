import { convert } from './src/convert.js';
import { UserError } from './src/util.js';
import { t, setLang, getLang, SUPPORTED_LANGS } from './src/i18n.js';
import { isArchiveName, listArchiveEntries, extractArchiveEntry, closeArchive } from './src/archive.js';
import {
  runBatch, collectFromDataTransfer, collectFromFileList, buildBatchZip, isBookName,
} from './src/batch.js';
import * as stash from './src/stash.js';

const $ = id => document.getElementById(id);
const sections = ['drop', 'archive', 'progress', 'batch', 'batchdone', 'done', 'error'];
let busy = false;
let currentUrl = null;
let zipUrl = null;
let archiveEntries = [];
let cancelled = false;
let failedInputs = null; // вход пачки для «повторить упавшие»

function show(name) {
  for (const s of sections) $(s).hidden = s !== name;
}

function formatSize(n) {
  return n > 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`;
}

function setUrl(kind, url) {
  if (kind === 'zip') { if (zipUrl) URL.revokeObjectURL(zipUrl); zipUrl = url; }
  else { if (currentUrl) URL.revokeObjectURL(currentUrl); currentUrl = url; }
}

function applyI18n() {
  document.documentElement.lang = getLang();
  document.querySelectorAll('[data-i18n]').forEach(el => {
    el.textContent = t(el.dataset.i18n);
  });
  document.querySelectorAll('[data-i18n-aria]').forEach(el => {
    el.setAttribute('aria-label', t(el.dataset.i18nAria));
  });
  const sel = $('lang');
  if (sel && sel.value !== getLang()) sel.value = getLang();
}

function readOptions() {
  return {
    outputFormat: $('format').value,
    typography: {
      fontSize: Number($('fontSize').value) || 20,
      lineHeight: Number($('lineHeight').value) || 1.4,
      marginTop: Number($('margin').value) || 40,
      marginBottom: Number($('margin').value) || 40,
      marginLeft: Number($('margin').value) || 40,
      marginRight: Number($('margin').value) || 40,
      fontFamily: $('fontFamily').value || 'serif',
    },
  };
}

/** Форматы для пачки: 'both' → пара epub+xtc (книга парсится один раз). */
const formatsFor = key =>
  key === 'both' ? ['epub', 'xtc'] :
  (key === 'epub' || key === 'xtc' || key === 'xtch') ? [key] : ['epub'];

// --- одиночная конвертация (как раньше) ---
async function runConvert(file) {
  busy = true;
  $('fname').textContent = file.name;
  $('barfill').style.width = '2%';
  $('stage').textContent = t('progress.start');
  show('progress');
  try {
    const res = await convert(file, (msg, frac) => {
      $('stage').textContent = msg;
      $('barfill').style.width = `${Math.round(Math.max(0.02, Math.min(1, frac)) * 100)}%`;
    }, readOptions());
    setUrl('file', URL.createObjectURL(res.blob));
    const a = $('download');
    a.href = currentUrl;
    a.download = res.filename;
    a.textContent = t('download', { filename: res.filename });
    const extra = res.pages ? ` · ${res.pages} pages` : (res.hasCover ? t('coverSuffix') : '');
    $('summary').textContent =
      t('summary', { chapters: res.chapters, size: formatSize(res.blob.size), cover: extra });
    show('done');
  } catch (e) {
    console.error(e);
    $('errmsg').textContent = e instanceof UserError ? e.message : t('error.generic');
    show('error');
  } finally {
    busy = false;
  }
}

// --- маршрут одиночного входа ---
async function handleFile(file) {
  if (!file || busy) return;
  busy = true;
  setUrl('file', null);
  await closeArchive();
  archiveEntries = [];

  if (isArchiveName(file.name)) {
    $('stage') && ($('stage').textContent = t('archive.reading'));
    show('progress');
    $('fname').textContent = file.name;
    $('barfill').style.width = '2%';
    try {
      const entries = await listArchiveEntries(file);
      archiveEntries = entries;
      renderArchiveList(entries);
      $('barfill').style.width = '100%';
      show('archive');
    } catch (e) {
      console.error(e);
      $('errmsg').textContent = e instanceof UserError ? e.message : t('error.generic');
      show('error');
    } finally {
      busy = false;
    }
    return;
  }

  busy = false;
  await runConvert(file);
}

// --- пакетный режим ---
function batchRow(it) {
  const li = document.createElement('li');
  li.className = `st-${it.state}`;
  const name = document.createElement('span');
  name.textContent = it.path || it.name;
  const st = document.createElement('span');
  st.className = 'st';
  st.textContent = t(`batch.state.${it.state}`);
  li.append(name, st);
  return li;
}

function resultRow(out) {
  const li = document.createElement('li');
  const btn = document.createElement('a');
  btn.className = 'dl';
  btn.textContent = out.filename;
  btn.href = '#';
  btn.addEventListener('click', async e => {
    e.preventDefault();
    const blob = await stash.getResult(out.id);
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = out.filename;
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  });
  const size = document.createElement('span');
  size.className = 'size';
  size.textContent = formatSize(out.size);
  li.append(btn, size);
  return li;
}

async function startBatch(inputs) {
  if (!inputs || !inputs.length || busy) return;
  cancelled = false;
  busy = true;
  failedInputs = null;
  show('batch');
  const live = [];
  $('batchfill').style.width = '0%';
  $('batch-count').textContent = t('batch.progress', { done: 0, total: inputs.length });
  try {
    const res = await runBatch(inputs, {
      formats: formatsFor($('format').value),
      typography: readOptions().typography,
    }, {
      onUpdate: (snap, i) => { live[i] = snap; renderBatchList(live); },
      onProgress: (done, total) => {
        $('batchfill').style.width = `${Math.round((done / Math.max(1, total)) * 100)}%`;
        $('batch-count').textContent = t('batch.progress', { done, total });
      },
      isCancelled: () => cancelled,
    });
    failedInputs = res.failedInputs;
    await renderBatchDone(res);
  } catch (e) {
    console.error(e);
    $('errmsg').textContent = e instanceof UserError ? e.message : t('error.generic');
    show('error');
  } finally {
    busy = false; cancelled = false;
  }
}

function renderBatchList(items) {
  const ul = $('batch-list');
  ul.innerHTML = '';
  for (const it of items) ul.append(batchRow(it));
  ul.scrollTop = ul.scrollHeight;
}

async function renderBatchDone(res) {
  const items = res.items;
  const ready = items.filter(it => it.state === 'ok');
  const failures = items.filter(it => it.state === 'error');
  const skipped = items.filter(it => it.state === 'skipped').length;
  const expanded = items.filter(it => it.state === 'expanded').length; // архивы не книги
  const size = ready.reduce((a, it) => a + it.outputs.reduce((x, o) => x + o.size, 0), 0);

  $('batch-summary').textContent =
    t('batch.done.ok', { ok: ready.length, total: Math.max(ready.length, items.length - skipped - expanded), size: formatSize(size) });
  if (size > 500 * 1048576) {
    $('batch-warn').hidden = false;
    $('batch-warn').textContent = t('batch.big.warning', { size: formatSize(size) });
  } else $('batch-warn').hidden = true;

  $('batchfill').style.width = '100%';
  const ul = $('batch-results');
  ul.innerHTML = '';
  for (const it of ready) for (const o of it.outputs) ul.append(resultRow(o));

  const errs = $('batch-errors');
  errs.innerHTML = '';
  if (failures.length) {
    errs.hidden = false;
    for (const it of failures) {
      const d = document.createElement('div');
      d.textContent = `${it.path || it.name}: ${it.error || t('batch.item.failed')}`;
      errs.append(d);
    }
  } else errs.hidden = true;
  $('batch-retry').hidden = !failures.length;
  await buildZip();
  await showStorage();
  show('batchdone');
}

/** Zip = всё, что лежит в хранилище (текущая пачка + предыдущие, пока не очищено). */
async function buildZip() {
  let meta = null;
  try { meta = await stash.getMeta(); } catch { /* нет хранилища */ }
  const items = meta || [];
  const a = $('batch-zip');
  if (!items.length) { a.hidden = true; return; }
  a.hidden = false;
  a.textContent = t('batch.download.all', { count: items.length });
  a.removeAttribute('href');
  try {
    const { blob } = await buildBatchZip(items);
    setUrl('zip', URL.createObjectURL(blob));
    a.href = zipUrl;
    a.download = 'xteink-converted.zip';
  } catch (e) {
    console.error('zip build failed', e);
    a.hidden = true;
  }
}

async function showStorage() {
  const est = await stash.storageUsage();
  $('batch-storage').textContent = est
    ? t('batch.storage', { used: formatSize(est.usage) })
    : '';
}

function renderArchiveList(entries) {
  const ul = $('archive-list');
  ul.innerHTML = '';
  for (const entry of entries) {
    const li = document.createElement('li');
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = `${entry.name} (${formatSize(entry.size || 0)})`;
    btn.addEventListener('click', async () => {
      if (busy) return;
      busy = true;
      try {
        const file = await extractArchiveEntry(entry);
        await closeArchive();
        archiveEntries = [];
        await runConvert(file);
      } catch (e) {
        console.error(e);
        $('errmsg').textContent = e instanceof UserError ? e.message : t('error.generic');
        show('error');
        busy = false;
      }
    });
    li.appendChild(btn);
    ul.appendChild(li);
  }
}

// --- pick / drop ---
const drop = $('drop'), input = $('file'), dirInput = $('dirinput');
$('pick').addEventListener('click', e => { e.stopPropagation(); input.click(); });
$('pick-batch').addEventListener('click', e => { e.stopPropagation(); dirInput.click(); });
drop.addEventListener('click', () => input.click());
drop.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.click(); } });
input.setAttribute('multiple', '');
input.addEventListener('change', () => {
  const files = collectFromFileList(input.files);
  input.value = '';
  if (files.length === 1 && !isArchiveName(files[0].name)) handleFile(files[0].file);
  else if (files.length) startBatch(files);
});
dirInput.addEventListener('change', () => {
  const files = collectFromFileList(dirInput.files);
  dirInput.value = '';
  if (files.length) startBatch(files);
});
for (const ev of ['dragenter', 'dragover']) {
  window.addEventListener(ev, e => { e.preventDefault(); if (!busy) drop.classList.add('over'); });
}
for (const ev of ['dragleave', 'drop']) {
  window.addEventListener(ev, e => { e.preventDefault(); drop.classList.remove('over'); });
}
window.addEventListener('drop', async e => {
  const dt = e.dataTransfer;
  if (!dt) return;
  // Entry-флаг обязан быть снят синхронно, до асинхронных действий
  const hasDir = dt.items && Array.from(dt.items).some(it => {
    const en = it.webkitGetAsEntry && it.webkitGetAsEntry();
    return !!en && en.isDirectory;
  });
  let files = [];
  try { files = await collectFromDataTransfer(dt); } catch { /* старые браузеры */ }
  if (!files.length && dt.files && dt.files.length) files = collectFromFileList(dt.files);
  if (files.length === 1 && !hasDir && !isArchiveName(files[0].name)) handleFile(files[0].file);
  else if (files.length) startBatch(files);
});
$('again').addEventListener('click', () => show('drop'));
$('retry').addEventListener('click', () => show('drop'));
$('batch-again').addEventListener('click', () => show('drop'));
$('batch-cancel').addEventListener('click', () => { cancelled = true; });
$('batch-clear').addEventListener('click', async () => {
  await stash.clearStash();
  setUrl('zip', null); setUrl('file', null);
  $('batch-results').innerHTML = '';
  show('drop');
});
$('batch-retry').addEventListener('click', () => { if (failedInputs && !busy) startBatch(failedInputs); });
$('archive-cancel').addEventListener('click', async () => {
  await closeArchive();
  archiveEntries = [];
  show('drop');
});

// language
const langSel = $('lang');
langSel.value = getLang();
langSel.addEventListener('change', () => {
  setLang(langSel.value);
  applyI18n();
});
window.addEventListener('xteink:lang', applyI18n);

// Test hook
window.__xteinkConvert = handleFile;
window.__xteinkConvertBatch = startBatch;
window.__xteinkConvertRaw = convert;

// --- PWA / offline ---
const badge = $('offline');
async function checkOffline() {
  try {
    const hit = await caches.match('vendor/jszip.min.js');
    const done = !!hit && !!navigator.serviceWorker.controller;
    badge.textContent = done ? t('offline.ready') : t('offline.preparing');
    badge.classList.toggle('ready', done);
  } catch {
    badge.textContent = t('offline.unavailable');
  }
}
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').then(() => navigator.serviceWorker.ready)
    .then(() => { checkOffline(); setTimeout(checkOffline, 1500); });
  navigator.serviceWorker.addEventListener('controllerchange', () => setTimeout(checkOffline, 500));
  checkOffline();
} else {
  badge.textContent = t('offline.unsupported');
}

applyI18n();
