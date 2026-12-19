// Однофайловая сборка ядра: ESM (для бандлеров/модулей) и IIFE (глобальный XteinkCore).
// JSZip не бандлится — ядро берёт его из globalThis.JSZip. libarchive worker и wasm
// остаются отдельными файлами (путь задаётся через configure({ archiveWorkerUrl })).
import { build } from 'esbuild';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const entry = join(root, 'core', 'index.js');

const common = {
  entryPoints: [entry],
  bundle: true,
  minify: true,
  legalComments: 'eof',
  target: ['es2020'],
  // libarchive.js читает import.meta.url только когда workerUrl не задан
  logOverride: { 'empty-import-meta': 'silent' },
};

/** @param {{outdir?:string, formats?:Array<'esm'|'iife'>, iifeName?:string}} opts */
export async function buildCore({ outdir = join(root, 'dist-core'), formats = ['esm', 'iife'], iifeName = 'xteink-core.iife.js' } = {}) {
  const outputs = [];
  if (formats.includes('esm')) {
    const outfile = join(outdir, 'xteink-core.mjs');
    await build({ ...common, format: 'esm', outfile });
    outputs.push(outfile);
  }
  if (formats.includes('iife')) {
    const outfile = join(outdir, iifeName);
    await build({ ...common, format: 'iife', globalName: 'XteinkCore', outfile });
    outputs.push(outfile);
  }
  return outputs;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const files = await buildCore();
  console.log('Core built:\n  ' + files.join('\n  '));
}
