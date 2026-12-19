// Внедряемое хранилище и доставка результатов через onResult.
import { setupDom } from './helpers/dom.js';
setupDom();
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const { runBatch } = await import('../core/batch.js');
const { createMemoryStore, createIdbStore } = await import('../core/store.js');
const { UserError } = await import('../core/util.js');

const txt = readFileSync(new URL('./fixtures/sample.txt', import.meta.url));
const input = name => ({ file: new File([txt], name, { type: 'text/plain' }), name, path: name });

test('memory store keeps results and meta', async () => {
  const store = createMemoryStore();
  await store.putResult('a', new Blob(['x']));
  await store.putMeta([{ id: 'a' }]);
  assert.equal((await store.getResult('a')).size, 1);
  assert.deepEqual(await store.getMeta(), [{ id: 'a' }]);
  assert.equal(await store.getResult('missing'), null);
  await store.clear();
  assert.deepEqual(await store.getMeta(), []);
});

test('createIdbStore falls back to memory without indexedDB', async () => {
  const store = createIdbStore();
  await store.putResult('k', new Blob(['yy']));
  assert.equal((await store.getResult('k')).size, 2);
});

test('onResult receives each output blob before the item is ok', async () => {
  const seen = [];
  const states = [];
  const res = await runBatch([input('a.txt'), input('b.txt')], { formats: ['epub', 'xtc'] }, {
    onUpdate: s => states.push(s.state),
    onResult: async (out, blob, item) => { seen.push({ name: out.filename, ext: out.ext, size: blob.size, path: item.path }); },
  });
  assert.equal(res.failed, 0);
  assert.equal(seen.length, 4);
  assert.deepEqual(seen.map(s => s.ext), ['epub', 'xtc', 'epub', 'xtc']);
  assert.ok(seen.every(s => s.size > 0));
  assert.ok(states.includes('delivering'));
});

test('keepResults:false does not touch the store', async () => {
  const store = createMemoryStore();
  const res = await runBatch([input('a.txt')], { formats: ['epub'], store, keepResults: false }, { onResult() {} });
  assert.equal(res.items[0].state, 'ok');
  assert.deepEqual(await store.getMeta(), []);
  assert.equal(await store.getResult(res.items[0].outputs[0].id), null);
});

test('onResult failure marks the book as failed and the batch continues', async () => {
  let calls = 0;
  const res = await runBatch([input('a.txt'), input('b.txt')], { formats: ['epub'] }, {
    onResult: async () => { if (++calls === 1) throw new UserError('upload broke'); },
  });
  assert.equal(res.items[0].state, 'error');
  assert.equal(res.items[0].error, 'upload broke');
  assert.equal(res.items[1].state, 'ok');
  assert.equal(res.failedInputs.length, 1);
});
