// Пакет плагина соответствует контракту Plugin Hub и ограничениям прошивки CrossPoint.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, basename } from 'node:path';

const { buildPlugin, patchWorker, PLUGIN_NAME } = await import('../scripts/build-plugin.mjs');

const tmp = mkdtempSync(join(tmpdir(), 'xtk-plugin-'));
const outDir = join(tmp, `${PLUGIN_NAME}.crosspoint-plugin`);
const { manifest } = await buildPlugin({ outDir });
test.after(() => rmSync(tmp, { recursive: true, force: true }));

test('payload directory stem matches manifest name', () => {
  assert.equal(basename(outDir), `${manifest.name}.crosspoint-plugin`);
  assert.match(manifest.name, /^[a-z0-9]+(-[a-z0-9]+)*$/);
});

test('manifest has a three-part version and a browser mount on the File Manager', () => {
  assert.match(manifest.version, /^\d+\.\d+\.\d+$/);
  assert.equal(manifest.mount, 'files');
  assert.ok(manifest.title && manifest.description);
});

test('declared files are flat, safe, unique and exist; nothing undeclared ships', () => {
  const files = manifest.files;
  assert.ok(files.includes('manifest.json'));
  assert.ok(files.includes('plugin.js'));
  assert.equal(new Set(files).size, files.length);
  for (const f of files) {
    // /plugin?name=&file= принимает только одиночный компонент пути
    assert.ok(!/[\\/]|\.\./.test(f) && !f.startsWith('.'), `unsafe file entry: ${f}`);
    assert.ok(existsSync(join(outDir, f)), `missing file: ${f}`);
  }
  assert.deepEqual(readdirSync(outDir).sort(), [...files].sort());
});

test('plugin.js registers synchronously and README fits the on-device viewer', () => {
  const js = readFileSync(join(outDir, 'plugin.js'), 'utf8');
  assert.match(js, /CrossPoint\.registerPlugin/);
  assert.ok(readFileSync(join(outDir, 'README.md')).length < 16 * 1024);
});

test('worker bundle resolves libarchive.wasm through the plugin file endpoint', () => {
  const worker = readFileSync(join(outDir, 'worker-bundle.js'), 'utf8');
  assert.match(worker, /\/plugin\?name=/);
  assert.match(worker, /&file=libarchive\.wasm/);
  assert.throws(() => patchWorker('no pattern here'), /not found/);
});

test('committed payload, when present, matches the package version', () => {
  const committed = join(new URL('..', import.meta.url).pathname.replace(/^\/(\w:)/, '$1'), `${PLUGIN_NAME}.crosspoint-plugin`, 'manifest.json');
  if (!existsSync(committed)) return;
  const m = JSON.parse(readFileSync(committed, 'utf8'));
  assert.equal(m.version, manifest.version, 'run npm run build:plugin');
  assert.deepEqual(m.files, manifest.files);
});
