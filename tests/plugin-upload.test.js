// Загрузчик плагина: протокол WebSocket :81, откат на POST /upload, коллизии имён.
import test from 'node:test';
import assert from 'node:assert/strict';

const { createUploader, reserveName, normalizeDir, WS_CHUNK, WS_MAX_FRAME } = await import('../plugin/upload.js');

/** Фейковый сервер WebSocket CrossPoint. mode: 'ok' | 'refuse' | 'error' | 'drop' (обрыв после первого чанка).
 * Как links2004/WebSockets на ESP32, рвёт соединение на кадре больше 15 КБ. */
function fakeWs(mode, log) {
  return class {
    constructor(url) {
      this.url = url; this.readyState = 0; this.bufferedAmount = 0;
      this.expected = 0; this.got = 0;
      log.push({ type: 'open', url });
      setTimeout(() => {
        if (mode === 'refuse') { this.onerror && this.onerror({}); this.onclose && this.onclose({}); return; }
        this.readyState = 1;
        this.onopen && this.onopen();
      }, 0);
    }
    send(data) {
      if (typeof data === 'string') {
        log.push({ type: 'start', msg: data });
        const [, name, size, path] = /^START:(.*):(\d+):(.*)$/.exec(data);
        Object.assign(this, { name, path, expected: Number(size) });
        setTimeout(() => this.onmessage({ data: mode === 'error' ? 'ERROR:Write failed - disk full?' : 'READY' }), 0);
        return;
      }
      log.push({ type: 'chunk', size: data.byteLength });
      const tooBig = data.byteLength > WS_MAX_FRAME;
      if (tooBig || (mode === 'drop' && !this.dropped)) {
        this.dropped = true;
        this.readyState = 3;
        setTimeout(() => { this.onerror && this.onerror({}); this.onclose && this.onclose({}); }, 0);
        return;
      }
      this.got += data.byteLength;
      if (this.got >= this.expected) setTimeout(() => this.onmessage({ data: 'DONE' }), 0);
    }
    close() { this.readyState = 3; }
  };
}

function fakeFetch(names, log) {
  return async (url, init = {}) => {
    log.push({ url, method: init.method || 'GET', body: init.body });
    if (url.startsWith('/api/files')) {
      return { ok: true, status: 200, json: async () => names.map(name => ({ name, size: 1, isDirectory: false })) };
    }
    if (url.startsWith('/upload')) return { ok: true, status: 200, text: async () => 'ok' };
    return { ok: false, status: 404, text: async () => 'nope' };
  };
}

const blob = (n = 100000) => new Blob([new Uint8Array(n)]);

test('normalizeDir cleans and rejects traversal', () => {
  assert.equal(normalizeDir(''), '/');
  assert.equal(normalizeDir('Books/'), '/Books');
  assert.equal(normalizeDir('\\Books\\\\Sci'), '/Books/Sci');
  assert.throws(() => normalizeDir('/a/../b'));
});

test('reserveName is case-insensitive and NFC', () => {
  const used = new Set(['book.epub']);
  assert.equal(reserveName('Book.epub', used), 'Book (2).epub');
  assert.equal(reserveName('Book.epub', used), 'Book (3).epub');
  assert.equal(reserveName('Йо.epub'.normalize('NFD'), used), 'Йо.epub'.normalize('NFC'));
});

test('uploads over WebSocket with the START protocol', async () => {
  const log = [];
  const up = createUploader({ fetchImpl: fakeFetch([], log), WebSocketImpl: fakeWs('ok', log), wsUrl: 'ws://dev:81/' });
  const existing = await up.listNames('/Books');
  const name = await up.upload(blob(), 'A.epub', '/Books', { existing });
  assert.equal(name, 'A.epub');
  const start = log.find(l => l.type === 'start');
  assert.equal(start.msg, 'START:A.epub:100000:/Books');
  assert.ok(!log.some(l => l.url && l.url.startsWith('/upload')));
  const chunks = log.filter(l => l.type === 'chunk').map(l => l.size);
  assert.equal(chunks.reduce((a, b) => a + b, 0), 100000);
  assert.ok(Math.max(...chunks) <= WS_CHUNK && WS_CHUNK <= WS_MAX_FRAME);
});

test('a WebSocket drop mid-transfer re-sends the file over HTTP with overwrite', async () => {
  const log = [];
  const up = createUploader({ fetchImpl: fakeFetch([], log), WebSocketImpl: fakeWs('drop', log), wsUrl: 'ws://dev:81/' });
  const existing = new Set();
  assert.equal(await up.upload(blob(50000), 'Big.xtc', '/Books', { existing }), 'Big.xtc');
  const http = log.filter(l => l.url && l.url.startsWith('/upload'));
  assert.equal(http.length, 1);
  assert.equal(http[0].url, '/upload?path=%2FBooks&overwrite=1');
  assert.equal(http[0].body.get('file').name, 'Big.xtc');
  assert.equal(up.usesWebSocket, false);
});

test('existing name gets a suffix unless overwrite is on', async () => {
  const log = [];
  const up = createUploader({ fetchImpl: fakeFetch(['a.epub'], log), WebSocketImpl: fakeWs('ok', log), wsUrl: 'ws://dev:81/' });
  const existing = await up.listNames('/');
  assert.equal(await up.upload(blob(10), 'A.epub', '/', { existing }), 'A (2).epub');

  const name = await up.upload(blob(10), 'a.epub', '/', { existing, overwrite: true });
  assert.equal(name, 'a.epub');
  const http = log.filter(l => l.url && l.url.startsWith('/upload'));
  assert.equal(http.length, 1);
  assert.match(http[0].url, /overwrite=1/);
  assert.equal(http[0].body.get('file').name, 'a.epub');
});

test('falls back to HTTP when the WebSocket port is unreachable, and stays there', async () => {
  const log = [];
  const up = createUploader({ fetchImpl: fakeFetch([], log), WebSocketImpl: fakeWs('refuse', log), wsUrl: 'ws://dev:81/' });
  await up.upload(blob(10), 'one.epub', '/Books', {});
  await up.upload(blob(10), 'two.epub', '/Books', {});
  assert.equal(log.filter(l => l.type === 'open').length, 1);
  const http = log.filter(l => l.url && l.url.startsWith('/upload'));
  assert.equal(http.length, 2);
  assert.equal(http[0].url, '/upload?path=%2FBooks');
  assert.equal(up.usesWebSocket, false);
});

test('server ERROR over WebSocket is reported, not retried over HTTP', async () => {
  const log = [];
  const up = createUploader({ fetchImpl: fakeFetch([], log), WebSocketImpl: fakeWs('error', log), wsUrl: 'ws://dev:81/' });
  await assert.rejects(up.upload(blob(10), 'x.epub', '/', {}), /disk full/);
  assert.ok(!log.some(l => l.url && l.url.startsWith('/upload')));
});
