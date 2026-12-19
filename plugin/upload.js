// Загрузка готовых файлов на SD-карту CrossPoint с той же страницы (same-origin).
// Быстрый путь — WebSocket на порту HTTP+1, обычно 81 (START:<name>:<size>:<path> → READY → чанки → DONE),
// он никогда не перезаписывает файлы. Запасной путь и перезапись — POST /upload?path=&overwrite=1.
// Устройство обслуживает одно соединение за раз, поэтому файлы грузятся строго по очереди.

// links2004/WebSockets на ESP32 рвёт соединение на кадре больше 15 КБ (WEBSOCKETS_MAX_DATA_SIZE);
// File Manager прошивки шлёт по 4 КБ — делаем так же.
export const WS_CHUNK = 4096;
export const WS_MAX_FRAME = 15 * 1024;

function defaultWsUrl() {
  if (typeof location === 'undefined') return '';
  const httpPort = Number(location.port || 80);
  return `ws://${location.hostname}:${httpPort + 1}/`;
}

const nameKey = name => name.normalize('NFC').toLowerCase();

export function normalizeDir(path) {
  let p = String(path || '/').trim().replace(/\\/g, '/').replace(/\/{2,}/g, '/');
  if (!p.startsWith('/')) p = '/' + p;
  if (p.length > 1) p = p.replace(/\/+$/, '');
  if (p.split('/').some(seg => seg === '..')) throw new Error('bad path');
  return p;
}

/** Свободное имя в папке: «Книга.epub» → «Книга (2).epub», сравнение без учёта регистра. */
export function reserveName(name, existing) {
  const nfc = name.normalize('NFC');
  if (!existing.has(nameKey(nfc))) { existing.add(nameKey(nfc)); return nfc; }
  const dot = nfc.lastIndexOf('.');
  const stem = dot > 0 ? nfc.slice(0, dot) : nfc;
  const ext = dot > 0 ? nfc.slice(dot) : '';
  for (let n = 2; ; n++) {
    const cand = `${stem} (${n})${ext}`;
    if (!existing.has(nameKey(cand))) { existing.add(nameKey(cand)); return cand; }
  }
}

class WsStartError extends Error {}
class WsTransportError extends Error {}

/**
 * @param {{fetchImpl?:Function, WebSocketImpl?:Function, wsUrl?:string, origin?:string}} deps
 */
export function createUploader(deps = {}) {
  const fetchImpl = deps.fetchImpl || ((...a) => fetch(...a));
  const WebSocketImpl = deps.WebSocketImpl || (typeof WebSocket !== 'undefined' ? WebSocket : null);
  const origin = deps.origin || '';
  const wsUrl = deps.wsUrl || defaultWsUrl();
  let wsDisabled = !WebSocketImpl || !wsUrl;

  /** Имена файлов в папке (ключи NFC + нижний регистр). */
  async function listNames(dir) {
    const r = await fetchImpl(`${origin}/api/files?path=${encodeURIComponent(dir)}&_=${Date.now()}`);
    if (!r.ok) throw new Error(`/api/files ${r.status}`);
    const entries = await r.json();
    return new Set((Array.isArray(entries) ? entries : []).map(e => nameKey(String(e.name || ''))));
  }

  async function viaHttp(blob, name, dir, overwrite, onProgress) {
    const form = new FormData();
    form.append('file', blob, name);
    const url = `${origin}/upload?path=${encodeURIComponent(dir)}${overwrite ? '&overwrite=1' : ''}`;
    const r = await fetchImpl(url, { method: 'POST', body: form });
    if (!r.ok) {
      let text = '';
      try { text = await r.text(); } catch { /* пусто */ }
      throw new Error(text || `HTTP ${r.status}`);
    }
    if (onProgress) onProgress(blob.size, blob.size);
  }

  function viaWs(blob, name, dir, onProgress) {
    return new Promise((resolve, reject) => {
      let ws;
      try { ws = new WebSocketImpl(wsUrl); } catch (e) { reject(new WsStartError(String(e && e.message || e))); return; }
      ws.binaryType = 'arraybuffer';
      let started = false, finished = false;
      const fail = (err) => {
        if (finished) return;
        finished = true;
        try { ws.close(); } catch { /* уже закрыт */ }
        reject(err);
      };
      ws.onopen = () => ws.send(`START:${name}:${blob.size}:${dir}`);
      ws.onmessage = async (ev) => {
        const msg = typeof ev.data === 'string' ? ev.data : '';
        if (msg === 'READY') {
          started = true;
          try {
            for (let off = 0; off < blob.size; off += WS_CHUNK) {
              while (ws.bufferedAmount > WS_CHUNK * 2 && ws.readyState === 1) await new Promise(r => setTimeout(r, 5));
              if (ws.readyState !== 1) throw new WsTransportError('WebSocket closed during upload');
              ws.send(await blob.slice(off, off + WS_CHUNK).arrayBuffer());
              if (onProgress) onProgress(Math.min(off + WS_CHUNK, blob.size), blob.size);
            }
          } catch (e) { fail(e instanceof WsTransportError ? e : new WsTransportError(String(e && e.message || e))); }
        } else if (msg === 'DONE') {
          finished = true;
          try { ws.close(); } catch { /* ok */ }
          if (onProgress) onProgress(blob.size, blob.size);
          resolve();
        } else if (msg.startsWith('ERROR:')) {
          fail(new Error(msg.slice(6)));
        }
      };
      ws.onerror = () => fail(started ? new WsTransportError('WebSocket error during upload') : new WsStartError('WebSocket connection failed'));
      ws.onclose = () => fail(started ? new WsTransportError('WebSocket closed during upload') : new WsStartError('WebSocket closed'));
    });
  }

  /**
   * Загрузить один файл. existing — Set имён папки (из listNames), обновляется на месте.
   * @returns {Promise<string>} фактическое имя на карте
   */
  async function upload(blob, name, dir, { existing = new Set(), overwrite = false, onProgress } = {}) {
    let finalName = name.normalize('NFC');
    const taken = existing.has(nameKey(finalName));
    if (taken && overwrite) {
      await viaHttp(blob, finalName, dir, true, onProgress);
      return finalName;
    }
    finalName = reserveName(finalName, existing);
    if (!wsDisabled) {
      try {
        await viaWs(blob, finalName, dir, onProgress);
        return finalName;
      } catch (e) {
        if (e instanceof WsTransportError) {
          // Обрыв посреди передачи: прошивка удаляет недогруженный файл при отключении, но может
          // не успеть. Имя зарезервировано нами, поэтому перезапись затронет только наш кусок.
          wsDisabled = true;
          await viaHttp(blob, finalName, dir, true, onProgress);
          return finalName;
        }
        if (!(e instanceof WsStartError)) throw e;
        wsDisabled = true; // порт WebSocket недоступен (прокси, hotspot-клиент) — дальше только HTTP
      }
    }
    await viaHttp(blob, finalName, dir, false, onProgress);
    return finalName;
  }

  return { listNames, upload, get usesWebSocket() { return !wsDisabled; } };
}
