// Однофайловый IIFE-бандл ядра работает сам по себе (как core.js в плагине).
import { setupDom } from './helpers/dom.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { buildCore } = await import('../scripts/build-core.mjs');

const tmp = mkdtempSync(join(tmpdir(), 'xtk-core-'));
test.after(() => rmSync(tmp, { recursive: true, force: true }));

test('IIFE bundle exposes XteinkCore and converts a TXT book', async () => {
  const [file] = await buildCore({ outdir: tmp, formats: ['iife'], iifeName: 'core.js' });
  setupDom();
  // Непрямой eval: бандл объявляет глобальный var XteinkCore, как classic <script>
  (0, eval)(readFileSync(file, 'utf8'));
  const core = globalThis.XteinkCore;
  assert.equal(typeof core.convert, 'function');
  assert.equal(typeof core.runBatch, 'function');
  assert.ok(core.SUPPORTED.includes('fb2'));

  const cfg = core.configure({ archiveWorkerUrl: '/plugin?name=x&file=worker-bundle.js' });
  assert.equal(cfg.archiveWorkerUrl, '/plugin?name=x&file=worker-bundle.js');

  const txt = readFileSync(new URL('./fixtures/sample.txt', import.meta.url));
  const res = await core.convert(new File([txt], 'sample.txt', { type: 'text/plain' }));
  assert.match(res.filename, /\.epub$/);
  assert.ok(res.blob.size > 0);
  assert.ok(res.chapters >= 1);
});
