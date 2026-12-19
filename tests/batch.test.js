// Пакетный режим: очередь, отчёт об ошибках, дедупликация имён, zip «скачать всё».
import { setupDom } from './helpers/dom.js';
setupDom();
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const { runBatch, buildBatchZip, uniqueName, collectFromFileList } = await import('../src/batch.js');
const stash = await import('../src/stash.js');

const txt = readFileSync(new URL('./fixtures/sample.txt', import.meta.url));
const file = (name, data = txt) => new File([data], name, { type: 'text/plain' });
const asInput = f => ({ file: f, name: f.name, path: f.name });

test('runBatch converts each book to epub+xtc and saves to stash', async () => {
  const res = await runBatch([asInput(file('a.txt')), asInput(file('b.txt'))],
    { formats: ['epub', 'xtc'] },
    { onUpdate() {}, onProgress() {}, isCancelled: () => false });
  assert.equal(res.done, 2);
  assert.equal(res.failed, 0);
  for (const it of res.items) {
    assert.equal(it.state, 'ok');
    assert.deepEqual(it.outputs.map(o => o.ext), ['epub', 'xtc']);
    for (const o of it.outputs) assert.ok(/^\w/.test(o.filename));
  }
  const meta = await stash.getMeta();
  assert.equal(meta.filter(m => m.ext === 'epub').length >= 2, true);
  // blob реально лежит в хранилище
  const blob = await stash.getResult(meta[0].id);
  assert.ok(blob && blob.size > 0);
  await stash.clearStash();
});

test('runBatch reports failed files and keeps converting', async () => {
  const bad = new File([new Uint8Array([0, 1, 2, 3])], 'broken.txt', { type: 'text/plain' });
  const res = await runBatch([asInput(file('good.txt')), asInput(bad)],
    { formats: ['epub'] },
    { onUpdate() {}, onProgress() {}, isCancelled: () => false });
  assert.equal(res.failed, 1);
  assert.equal(res.items[0].state, 'ok');
  assert.equal(res.items[1].state, 'error');
  assert.ok(res.failedInputs.length === 1 && res.failedInputs[0].name === 'broken.txt');
  await stash.clearStash();
});

test('archives and unsupported files pass through with status, not crash', async () => {
  const zip = file('pack.zip', new Uint8Array([1, 2, 3]));
  const bad = file('image.bmp', new Uint8Array([9, 9]));
  const res = await runBatch([asInput(zip), asInput(bad)],
    { formats: ['epub'] },
    { onUpdate() {}, onProgress() {}, isCancelled: () => false });
  // пустой архив → понятная ошибка, неподдерживаемый файл → unsupported; очередь не падает
  assert.equal(res.items[0].state, 'error');
  assert.equal(res.items[1].state, 'unsupported');
  assert.equal(res.failed, 1); // unsupported не считается конверсионным сбоем
  await stash.clearStash();
});

test('archive with books inside expands into queue items and converts', async () => {
  // libarchive в jsdom не работает — подменяем обработчики архива на фейк fb2.zip
  const inner = file('Смертные машины.fb2', '<FictionBook><body><section><p>Тест.</p></section></body></FictionBook>');
  const archives = {
    list: async () => [{ path: 'book.fb2', name: 'Смертные машины.fb2', file: inner }],
    extract: async (e) => e.file,
    close: async () => {},
  };
  const zip = file('Riv_Smertnye.fb2.zip', new Uint8Array([1, 2]));
  const res = await runBatch([asInput(zip)],
    { formats: ['epub'], archives },
    { onUpdate() {}, onProgress() {}, isCancelled: () => false });
  const kids = res.items.filter(it => it.path.includes('fb2.zip/'));
  assert.equal(kids.length, 1);
  assert.equal(kids[0].state, 'ok');
  assert.equal(kids[0].outputs[0].ext, 'epub');
  assert.match(kids[0].outputs[0].filename, /\.epub$/);
  assert.equal(res.items[0].state, 'expanded');
  assert.equal(res.failed, 0);
});

test('uniqueName dedups filenames inside a batch', () => {
  const used = new Set();
  assert.equal(uniqueName('Book.epub', used), 'Book.epub');
  assert.equal(uniqueName('Book.epub', used), 'Book (2).epub');
  assert.equal(uniqueName('Book.epub', used), 'Book (3).epub');
});

test('collectFromFileList filters supported books and archives', () => {
  const list = [file('real.txt'), file('pic.bmp'), file('arch.zip')];
  const items = collectFromFileList(list);
  assert.deepEqual(items.map(i => i.name), ['real.txt', 'arch.zip']);
});

test('buildBatchZip assembles stored results into one zip', async () => {
  const res = await runBatch([asInput(file('one.txt')), asInput(file('two.txt'))],
    { formats: ['epub'] },
    { onUpdate() {}, onProgress() {}, isCancelled: () => false });
  const meta = await stash.getMeta();
  const { blob, count } = await buildBatchZip(meta);
  assert.equal(count, 2);
  assert.ok(blob.size > 0);
  const zip = await globalThis.JSZip.loadAsync(await blob.arrayBuffer());
  const names = Object.keys(zip.files).filter(n => !n.endsWith('/'));
  assert.equal(names.length, 2);
  assert.ok(names.some(n => n.endsWith('.epub')));
  await stash.clearStash();
});
