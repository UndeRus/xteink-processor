// Локальный mock веб-сервера CrossPoint для проверки плагина без устройства.
// Повторяет то, что нужно плагину: страница File Manager с plugin-host.js, /api/plugins,
// /plugin?name=&file= (с теми же MIME, что у прошивки), /api/files, /upload, /download
// и WebSocket-загрузку на порту HTTP+1. SD-карта — папка .dev-sd/ (или CP_SD).
//   npm run build:plugin && npm run dev:crosspoint   → http://localhost:8090/files
import { createServer } from 'node:http';
import { createReadStream, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync, createWriteStream, renameSync, rmSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Readable } from 'node:stream';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const PORT = Number(process.env.PORT || 8090);
const WS_PORT = Number(process.env.WS_PORT || PORT + 1); // прошивка: порт WebSocket = HTTP + 1
const SD = resolve(process.env.CP_SD || join(root, '.dev-sd'));
const PLUGIN_DIR = join(root, 'xteink-converter.crosspoint-plugin');

mkdirSync(SD, { recursive: true });

function sdPath(p) {
  const abs = resolve(SD, '.' + (String(p || '/').startsWith('/') ? p : '/' + p));
  if (abs !== SD && !abs.startsWith(SD + sep)) throw new Error('bad path');
  return abs;
}

function pluginContentType(file) {
  if (file.endsWith('.js')) return 'application/javascript';
  if (file.endsWith('.css')) return 'text/css';
  if (file.endsWith('.html')) return 'text/html';
  if (file.endsWith('.json')) return 'application/json';
  if (file.endsWith('.svg')) return 'image/svg+xml';
  return 'application/octet-stream';
}

const send = (res, status, body, type = 'text/plain') => {
  res.writeHead(status, { 'Content-Type': type });
  res.end(body);
};

function filesPage(path) {
  return `<!doctype html><html><head><meta charset="utf-8"><title>CrossPoint File Manager (dev)</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>body{font-family:system-ui,sans-serif;max-width:860px;margin:20px auto;padding:0 12px}
.card{border:1px solid #ccc;border-radius:8px;padding:14px;margin:12px 0}
#files li{padding:2px 0}</style></head><body>
<h1>File Manager <small>(dev mock)</small></h1>
<p>Path: <b id="path"></b></p>
<ul id="files"></ul>
<div id="plugin-container"></div>
<script src="/js/plugin-host.js"></script>
<script>
const currentPath = decodeURIComponent(new URLSearchParams(location.search).get('path') || '/');
document.getElementById('path').textContent = currentPath;
function loadScript(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.onload = resolve; s.onerror = () => reject(new Error('Failed to load ' + src));
    s.src = src; document.head.appendChild(s);
  });
}
let jszipPromise = null;
function ensureJszip() {
  if (typeof JSZip !== 'undefined') return Promise.resolve();
  if (!jszipPromise) jszipPromise = loadScript('/js/jszip.min.js');
  return jszipPromise;
}
fetch('/api/files?path=' + encodeURIComponent(currentPath)).then(r => r.json()).then(list => {
  const ul = document.getElementById('files');
  if (currentPath !== '/') {
    const up = currentPath.replace(/\\/[^/]*$/, '') || '/';
    ul.innerHTML = '<li><a href="/files?path=' + encodeURIComponent(up) + '">..</a></li>';
  }
  for (const e of list) {
    const li = document.createElement('li');
    const a = document.createElement('a');
    const p = (currentPath === '/' ? '' : currentPath) + '/' + e.name;
    a.href = e.isDirectory ? '/files?path=' + encodeURIComponent(p) : '/download?path=' + encodeURIComponent(p);
    a.textContent = e.name + (e.isDirectory ? '/' : ' (' + e.size + ' B)');
    li.append(a); ul.append(li);
  }
});
loadPlugins('files', ensureJszip);
</script></body></html>`;
}

function listDir(path) {
  const abs = sdPath(path);
  if (!existsSync(abs)) return [];
  return readdirSync(abs, { withFileTypes: true }).map(d => {
    const st = statSync(join(abs, d.name));
    return { name: d.name, size: d.isDirectory() ? 0 : st.size, isDirectory: d.isDirectory(), isEpub: /\.epub$/i.test(d.name) };
  });
}

function pluginsList() {
  if (!existsSync(join(PLUGIN_DIR, 'manifest.json'))) return [];
  const m = JSON.parse(readFileSync(join(PLUGIN_DIR, 'manifest.json'), 'utf8'));
  return [{ name: m.name, dir: `/.crosspoint/plugins/${m.name}`, title: m.title, mount: m.mount || 'settings', hasPluginJs: true, version: m.version, author: m.author }];
}

async function handleUpload(req, res, url) {
  const dir = sdPath(url.searchParams.get('path') || '/');
  const overwrite = /^(1|true)$/.test(url.searchParams.get('overwrite') || '');
  const request = new Request(`http://local${req.url}`, {
    method: 'POST', headers: req.headers, body: Readable.toWeb(req), duplex: 'half',
  });
  const form = await request.formData();
  const file = form.get('file');
  if (!file || typeof file === 'string') return send(res, 400, 'No file');
  const target = join(dir, file.name);
  if (existsSync(target) && !overwrite) return send(res, 400, `File already exists: ${file.name}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(target, Buffer.from(await file.arrayBuffer()));
  console.log(`[upload] ${target} (${file.size} B${overwrite ? ', overwrite' : ''})`);
  send(res, 200, `File uploaded successfully: ${file.name}`);
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  try {
    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/files')) {
      return send(res, 200, filesPage(url.searchParams.get('path') || '/'), 'text/html; charset=utf-8');
    }
    if (url.pathname === '/js/plugin-host.js') {
      return send(res, 200, readFileSync(join(root, 'scripts', 'dev-crosspoint', 'plugin-host.js')), 'application/javascript');
    }
    if (url.pathname === '/js/jszip.min.js') {
      return send(res, 200, readFileSync(join(root, 'vendor', 'jszip.min.js')), 'application/javascript');
    }
    if (url.pathname === '/api/plugins') return send(res, 200, JSON.stringify(pluginsList()), 'application/json');
    if (url.pathname === '/plugin') {
      const name = url.searchParams.get('name') || '', file = url.searchParams.get('file') || '';
      if (/[\\/]|\.\./.test(name + file)) return send(res, 400, 'bad plugin path');
      const p = join(PLUGIN_DIR, file);
      if (name !== pluginsList()[0]?.name || !existsSync(p) || statSync(p).isDirectory()) return send(res, 404, 'not found');
      res.writeHead(200, { 'Content-Type': pluginContentType(file), 'Cache-Control': 'no-cache' });
      return createReadStream(p).pipe(res);
    }
    if (url.pathname === '/api/files') return send(res, 200, JSON.stringify(listDir(url.searchParams.get('path') || '/')), 'application/json');
    if (url.pathname === '/download') {
      const p = sdPath(url.searchParams.get('path'));
      if (!existsSync(p)) return send(res, 404, 'not found');
      res.writeHead(200, { 'Content-Type': /\.epub$/i.test(p) ? 'application/epub+zip' : 'application/octet-stream' });
      return createReadStream(p).pipe(res);
    }
    if (req.method === 'POST' && url.pathname === '/upload') return await handleUpload(req, res, url);
    send(res, 404, 'not found');
  } catch (e) {
    console.error(e);
    send(res, 500, String(e && e.message || e));
  }
});

server.listen(PORT, () => {
  console.log(`CrossPoint mock: http://localhost:${PORT}/files  (SD: ${SD})`);
  if (!existsSync(PLUGIN_DIR)) console.warn('Plugin payload missing — run: npm run build:plugin');
});

// --- WebSocket-загрузка (порт 81), протокол как у прошивки ---
try {
  const { WebSocketServer } = await import('ws');
  // links2004/WebSockets на ESP32 закрывает соединение на кадре больше 15 КБ
  const wss = new WebSocketServer({ port: WS_PORT, maxPayload: 15 * 1024 });
  wss.on('connection', ws => {
    let up = null;
    ws.on('close', () => {
      if (!up) return;
      const aborted = up; up = null;
      aborted.out.destroy();
      try { rmSync(aborted.part, { force: true }); } catch { /* уже нет */ }
      console.log(`[ws upload] aborted ${aborted.target} at ${aborted.got}/${aborted.size} B`);
    });
    ws.on('error', e => console.warn(`[ws] ${e.message}`));
    ws.on('message', (data, isBinary) => {
      if (!isBinary) {
        const m = /^START:(.+):(\d+):(.*)$/.exec(String(data));
        if (!m) return ws.send('ERROR:Invalid START format');
        const [, name, size, path] = m;
        let dir;
        try { dir = sdPath(path); } catch { return ws.send('ERROR:Failed to create file'); }
        const target = join(dir, name);
        if (existsSync(target)) return ws.send(`ERROR:File already exists: ${name}`);
        mkdirSync(dir, { recursive: true });
        up = { target, part: target + '.wspart', size: Number(size), got: 0, out: createWriteStream(target + '.wspart') };
        return ws.send('READY');
      }
      if (!up) return ws.send('ERROR:No upload in progress');
      up.got += data.length;
      if (up.got > up.size) { up.out.destroy(); up = null; return ws.send('ERROR:Upload overflow'); }
      up.out.write(data);
      if (up.got === up.size) {
        const done = up; up = null;
        done.out.end(() => {
          renameSync(done.part, done.target);
          console.log(`[ws upload] ${done.target} (${done.size} B)`);
          ws.send(`PROGRESS:${done.size}:${done.size}`);
          ws.send('DONE');
        });
      }
    });
  });
  wss.on('error', e => console.warn(`WebSocket :${WS_PORT} unavailable (${e.code}); plugin will fall back to HTTP /upload`));
  wss.on('listening', () => console.log(`WebSocket upload: ws://localhost:${WS_PORT}/`));
} catch (e) {
  console.warn('ws package missing; only HTTP /upload is available');
}
