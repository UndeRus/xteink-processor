// Браузерный плагин CrossPoint: конвертирует книги ядром Xteink и загружает их на SD.
// Монтируется на странице File Manager (manifest mount: "files"). registerPlugin обязан
// вызываться синхронно при выполнении скрипта; ядро (core.js) грузится лениво при старте.
import { t, setLang, getLang, addMessages, SUPPORTED_LANGS } from '../core/i18n.js';
import { PLUGIN_MESSAGES } from './i18n.js';
import { createUploader, normalizeDir } from './upload.js';

addMessages(PLUGIN_MESSAGES);

/* global __PLUGIN_VERSION__ */
const VERSION = typeof __PLUGIN_VERSION__ !== 'undefined' ? __PLUGIN_VERSION__ : 'dev';

const SETTINGS_KEY = 'xteink-plugin-settings';
const SCRIPT_TIMEOUT_MS = 60000;
const ACCEPT = '.epub,.azw3,.azw,.mobi,.prc,.txt,.html,.htm,.xhtml,.fb2,.zip,.rar,.7z,.tar,.tgz,.gz';
const ACCEPT_RE = /\.(epub|azw3|azw|mobi|prc|txt|html?|xhtml|fb2|zip|rar|7z|tar|tgz|gz)$/i;
const LANG_NAMES = { vi: 'Tiếng Việt', en: 'English', ru: 'Русский' };
const DEFAULTS = { format: 'epub', fontSize: 20, lineHeight: 1.4, margin: 40, fontFamily: 'serif', overwrite: false };

const STYLE = `
.xtk{display:flex;flex-direction:column;gap:10px}
.xtk h2{margin:0}
.xtk .xtk-muted{opacity:.75;font-size:.9em;margin:0}
.xtk .xtk-drop{border:2px dashed currentColor;border-radius:8px;padding:18px;text-align:center;cursor:pointer;opacity:.85}
.xtk .xtk-drop.over{opacity:1;background:rgba(127,127,127,.15)}
.xtk .xtk-row{display:flex;flex-wrap:wrap;gap:8px 16px;align-items:center}
.xtk label{display:inline-flex;gap:6px;align-items:center}
.xtk input[type=number]{width:5em}
.xtk input.xtk-dest{flex:1;min-width:12em}
.xtk .xtk-bar{height:6px;background:rgba(127,127,127,.25);border-radius:3px;overflow:hidden}
.xtk .xtk-bar>div{height:100%;width:0;background:currentColor;transition:width .2s}
.xtk ul{list-style:none;margin:0;padding:0;max-height:16em;overflow:auto;font-size:.9em}
.xtk li{display:flex;justify-content:space-between;gap:8px;padding:2px 0;border-bottom:1px solid rgba(127,127,127,.2)}
.xtk li .st{white-space:nowrap;opacity:.8}
.xtk li.st-error .st{color:#c0392b;opacity:1}
.xtk li.st-ok .st{color:#27ae60;opacity:1}
.xtk .xtk-err{color:#c0392b;font-size:.9em;margin:0;white-space:pre-wrap}
`;

function loadSettings() {
  try { return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}') }; }
  catch { return { ...DEFAULTS }; }
}
function saveSettings(s) {
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(s)); } catch { /* приватный режим */ }
}

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    const timer = setTimeout(() => { s.remove(); reject(new Error('timeout: ' + src)); }, SCRIPT_TIMEOUT_MS);
    s.onload = () => { clearTimeout(timer); resolve(); };
    s.onerror = () => { clearTimeout(timer); s.remove(); reject(new Error('load failed: ' + src)); };
    s.src = src;
    document.head.appendChild(s);
  });
}

let corePromise = null;
/** JSZip (страница File Manager обычно уже загрузила его) + core.js из папки плагина. */
function ensureCore(api) {
  if (!corePromise) {
    corePromise = (async () => {
      if (typeof globalThis.JSZip === 'undefined') {
        if (typeof globalThis.ensureJszip === 'function') await globalThis.ensureJszip();
        else await loadScript('/js/jszip.min.js');
      }
      if (!globalThis.XteinkCore) await loadScript(api.pluginFile('core.js'));
      const core = globalThis.XteinkCore;
      core.configure({ archiveWorkerUrl: api.pluginFile('worker-bundle.js') });
      core.setLang(getLang());
      return core;
    })();
    corePromise.catch(() => { corePromise = null; });
  }
  return corePromise;
}

// --- сбор файлов: entries нужно забрать синхронно в обработчике drop ---
async function walkEntry(entry, dir = '') {
  const path = dir ? `${dir}/${entry.name}` : entry.name;
  if (entry.isFile) {
    const file = await new Promise((ok, err) => entry.file(ok, err));
    return [{ file, path, name: entry.name }];
  }
  if (entry.isDirectory) {
    const reader = entry.createReader();
    const out = [];
    let batch;
    do {
      batch = await new Promise((ok, err) => reader.readEntries(ok, err));
      for (const e of batch) out.push(...await walkEntry(e, path));
    } while (batch.length);
    return out;
  }
  return [];
}

async function collectDrop(dt) {
  const entries = [], loose = [];
  for (const it of Array.from(dt.items || [])) {
    const en = it.webkitGetAsEntry && it.webkitGetAsEntry();
    if (en) entries.push(en);
    else { const f = it.getAsFile && it.getAsFile(); if (f) loose.push({ file: f, path: f.name, name: f.name }); }
  }
  if (!entries.length && !loose.length) {
    for (const f of Array.from(dt.files || [])) loose.push({ file: f, path: f.name, name: f.name });
  }
  const walked = [];
  for (const en of entries) walked.push(...await walkEntry(en));
  return [...loose, ...walked].filter(it => ACCEPT_RE.test(it.name));
}

const fromFileList = list => Array.from(list || [])
  .filter(f => ACCEPT_RE.test(f.name))
  .map(f => ({ file: f, path: f.webkitRelativePath || f.name, name: f.name }));

function currentDir() {
  try { return normalizeDir(new URLSearchParams(location.search).get('path') || '/'); }
  catch { return '/'; }
}

const formatsFor = key =>
  key === 'both' ? ['epub', 'xtc'] : (key === 'xtc' || key === 'xtch') ? [key] : ['epub'];

function el(tag, props = {}, children = []) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') n.className = v;
    else if (k === 'text') n.textContent = v;
    else if (k in n) n[k] = v;
    else n.setAttribute(k, v);
  }
  for (const c of [].concat(children)) if (c) n.append(c);
  return n;
}

function render(container, api) {
  if (!document.getElementById('xtk-style')) {
    document.head.append(el('style', { id: 'xtk-style', text: STYLE }));
  }
  const settings = loadSettings();
  let inputs = [];
  let busy = false;
  let cancelled = false;

  const title = el('h2');
  const version = el('small', { class: 'xtk-muted', text: ` v${VERSION}` });
  const intro = el('p', { class: 'xtk-muted' });
  const fileInput = el('input', { type: 'file', multiple: true, accept: ACCEPT, hidden: true });
  const dropText = el('div');
  const picked = el('div', { class: 'xtk-muted' });
  const drop = el('div', { class: 'xtk-drop', tabIndex: 0, role: 'button' }, [dropText, picked]);

  const formatSel = el('select');
  for (const v of ['epub', 'xtc', 'xtch', 'both']) formatSel.append(el('option', { value: v }));
  const formatLbl = el('span');
  const langSel = el('select');
  for (const l of SUPPORTED_LANGS) langSel.append(el('option', { value: l, text: LANG_NAMES[l] || l }));
  const langLbl = el('span');

  const num = (min, max, step, value) => el('input', { type: 'number', min, max, step, value });
  const fontSize = num(12, 32, 1, settings.fontSize);
  const lineHeight = num(1.1, 2, 0.1, settings.lineHeight);
  const margin = num(16, 80, 1, settings.margin);
  const fontFamily = el('select');
  for (const v of ['serif', 'sans-serif', 'monospace']) fontFamily.append(el('option', { value: v, text: v }));
  const lblFont = el('span'), lblLine = el('span'), lblMargin = el('span'), lblFamily = el('span');
  const advSummary = el('summary');
  const xtcNote = el('p', { class: 'xtk-muted' });
  const adv = el('details', {}, [advSummary, el('div', { class: 'xtk-row' }, [
    el('label', {}, [lblFont, fontSize]), el('label', {}, [lblLine, lineHeight]),
    el('label', {}, [lblMargin, margin]), el('label', {}, [lblFamily, fontFamily]),
  ]), xtcNote]);

  const destLbl = el('span');
  const dest = el('input', { type: 'text', class: 'xtk-dest', value: currentDir() });
  const overwrite = el('input', { type: 'checkbox', checked: !!settings.overwrite });
  const overwriteLbl = el('span');

  const startBtn = el('button', { type: 'button', disabled: true });
  const cancelBtn = el('button', { type: 'button', hidden: true });
  const refreshBtn = el('button', { type: 'button', hidden: true });
  const bar = el('div');
  const barWrap = el('div', { class: 'xtk-bar', hidden: true }, [bar]);
  const stage = el('p', { class: 'xtk-muted' });
  const list = el('ul');
  const errBox = el('p', { class: 'xtk-err', hidden: true });

  formatSel.value = settings.format;
  fontFamily.value = settings.fontFamily;
  langSel.value = getLang();

  const root = el('div', { class: 'xtk' }, [
    title, intro, drop, fileInput,
    el('div', { class: 'xtk-row' }, [el('label', {}, [formatLbl, formatSel]), el('label', {}, [langLbl, langSel])]),
    adv,
    el('div', { class: 'xtk-row' }, [el('label', { style: 'flex:1' }, [destLbl, dest]), el('label', {}, [overwrite, overwriteLbl])]),
    el('div', { class: 'xtk-row' }, [startBtn, cancelBtn, refreshBtn]),
    barWrap, stage, errBox, list,
  ]);
  container.replaceChildren(root);

  function applyTexts() {
    title.textContent = t('plugin.title');
    title.append(version);
    intro.textContent = t('plugin.intro');
    dropText.textContent = t('plugin.drop');
    picked.textContent = inputs.length ? t('plugin.selected', { count: inputs.length }) : t('drop.formats');
    formatLbl.textContent = t('settings.format');
    for (const o of formatSel.options) o.textContent = o.value === 'both' ? t('settings.format.both') : o.value.toUpperCase();
    langLbl.textContent = t('lang.label');
    advSummary.textContent = t('settings.advanced');
    lblFont.textContent = t('settings.fontSize');
    lblLine.textContent = t('settings.lineHeight');
    lblMargin.textContent = t('settings.margin');
    lblFamily.textContent = t('settings.fontFamily');
    xtcNote.textContent = t('plugin.xtc.note');
    destLbl.textContent = t('plugin.dest');
    overwriteLbl.textContent = t('plugin.overwrite');
    startBtn.textContent = t('plugin.start');
    cancelBtn.textContent = t('plugin.cancel');
    refreshBtn.textContent = t('plugin.refresh');
  }

  function persist() {
    Object.assign(settings, {
      format: formatSel.value,
      fontSize: Number(fontSize.value) || DEFAULTS.fontSize,
      lineHeight: Number(lineHeight.value) || DEFAULTS.lineHeight,
      margin: Number(margin.value) || DEFAULTS.margin,
      fontFamily: fontFamily.value || DEFAULTS.fontFamily,
      overwrite: overwrite.checked,
    });
    saveSettings(settings);
  }
  for (const c of [formatSel, fontSize, lineHeight, margin, fontFamily, overwrite]) c.addEventListener('change', persist);

  langSel.addEventListener('change', () => {
    setLang(langSel.value);
    if (globalThis.XteinkCore) globalThis.XteinkCore.setLang(langSel.value);
    applyTexts();
  });

  function setInputs(items) {
    if (busy) return;
    inputs = items;
    startBtn.disabled = !inputs.length;
    list.replaceChildren(...inputs.map(it => row({ path: it.path, state: 'pending' })));
    errBox.hidden = true;
    refreshBtn.hidden = true;
    stage.textContent = '';
    applyTexts();
  }

  drop.addEventListener('click', () => { if (!busy) fileInput.click(); });
  drop.addEventListener('keydown', e => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); if (!busy) fileInput.click(); }
  });
  fileInput.addEventListener('change', () => { setInputs(fromFileList(fileInput.files)); fileInput.value = ''; });
  for (const ev of ['dragenter', 'dragover']) {
    drop.addEventListener(ev, e => { e.preventDefault(); e.stopPropagation(); if (!busy) drop.classList.add('over'); });
  }
  drop.addEventListener('dragleave', e => { e.preventDefault(); drop.classList.remove('over'); });
  drop.addEventListener('drop', async e => {
    e.preventDefault(); e.stopPropagation();
    drop.classList.remove('over');
    if (busy || !e.dataTransfer) return;
    setInputs(await collectDrop(e.dataTransfer));
  });

  function row(it, note) {
    const li = el('li', { class: `st-${it.state}` });
    const st = note && (it.state === 'error' || it.state === 'ok' || it.state === 'delivering') ? note : t(`batch.state.${it.state}`);
    li.append(el('span', { text: it.path || it.name }), el('span', { class: 'st', text: st }));
    return li;
  }

  cancelBtn.addEventListener('click', () => { cancelled = true; cancelBtn.disabled = true; });
  refreshBtn.addEventListener('click', () => location.reload());
  startBtn.addEventListener('click', () => start());

  async function start() {
    if (busy || !inputs.length) return;
    persist();
    let dir;
    try { dir = normalizeDir(dest.value); } catch (e) { showError(String(e.message || e)); return; }
    busy = true; cancelled = false;
    startBtn.disabled = true; cancelBtn.hidden = false; cancelBtn.disabled = false;
    barWrap.hidden = false; bar.style.width = '0%'; errBox.hidden = true;
    stage.textContent = t('plugin.loading');
    const notes = [];
    const snaps = [];
    let uploaded = 0;
    try {
      const core = await ensureCore(api);
      const uploader = createUploader();
      const existing = await uploader.listNames(dir);
      stage.textContent = t('plugin.busy');
      const res = await core.runBatch(inputs, {
        formats: formatsFor(settings.format),
        typography: {
          fontSize: settings.fontSize,
          lineHeight: settings.lineHeight,
          marginTop: settings.margin, marginBottom: settings.margin,
          marginLeft: settings.margin, marginRight: settings.margin,
          fontFamily: settings.fontFamily,
        },
        keepResults: false,
      }, {
        onUpdate: (snap, i) => {
          snaps[i] = snap;
          list.replaceChildren(...snaps.map((s, k) => s && row(s, s.state === 'error' ? s.error : notes[k])).filter(Boolean));
        },
        onProgress: (done, total) => { bar.style.width = `${Math.round((done / Math.max(1, total)) * 100)}%`; },
        isCancelled: () => cancelled,
        onResult: async (out, blob, item) => {
          const i = snaps.findIndex(s => s && s.path === item.path);
          const say = msg => { if (i >= 0) { notes[i] = msg; list.children[i] && (list.children[i].lastChild.textContent = msg); } };
          say(t('plugin.uploading', { name: out.filename }));
          stage.textContent = t('plugin.uploading', { name: out.filename });
          try {
            const finalName = await uploader.upload(blob, out.filename, dir, { existing, overwrite: settings.overwrite });
            uploaded++;
            say(t('plugin.uploaded', { name: finalName }));
          } catch (e) {
            throw new core.UserError(t('plugin.upload.failed', { error: (e && e.message) || String(e) }));
          }
        },
      });
      const ok = res.items.filter(it => it.state === 'ok').length;
      const total = res.items.filter(it => it.state !== 'expanded').length;
      stage.textContent = t('plugin.summary', { ok, total, files: uploaded });
      bar.style.width = '100%';
      refreshBtn.hidden = uploaded === 0;
    } catch (e) {
      console.error('[xteink-converter]', e);
      showError(t('plugin.load.failed', { error: (e && e.message) || String(e) }));
      stage.textContent = '';
    } finally {
      busy = false;
      cancelBtn.hidden = true;
      startBtn.disabled = !inputs.length;
    }
  }

  function showError(msg) {
    errBox.textContent = msg;
    errBox.hidden = false;
  }

  applyTexts();
}

console.info(`[xteink-converter] v${VERSION}`);
if (typeof CrossPoint !== 'undefined' && CrossPoint.registerPlugin) {
  CrossPoint.registerPlugin((container, api) => render(container, api));
}
