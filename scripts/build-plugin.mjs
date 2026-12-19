// Сборка SD-плагина CrossPoint в xteink-converter.crosspoint-plugin/ (payload для Plugin Hub).
// Прошивка отдаёт файлы плагина только из корня его папки (/plugin?name=&file=), поэтому
// всё плоское: plugin.js (UI), core.js (ядро, IIFE), worker-bundle.js + libarchive.wasm (архивы).
import { build } from 'esbuild';
import { readFileSync, writeFileSync, rmSync, mkdirSync, copyFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildCore } from './build-core.mjs';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
export const PLUGIN_NAME = 'xteink-converter';
export const PAYLOAD_DIR = join(root, `${PLUGIN_NAME}.crosspoint-plugin`);

const WASM_URL_ORIGINAL = 'new URL("libarchive.wasm",import.meta.url).href';
// Worker загружен как /plugin?name=<id>&file=worker-bundle.js: относительный URL указал бы на /libarchive.wasm
const WASM_URL_PATCHED =
  '(new URLSearchParams(self.location.search).get("file")' +
  '?"/plugin?name="+encodeURIComponent(new URLSearchParams(self.location.search).get("name"))+"&file=libarchive.wasm"' +
  ':new URL("libarchive.wasm",import.meta.url).href)';

export function patchWorker(source) {
  if (!source.includes(WASM_URL_ORIGINAL)) throw new Error('worker-bundle.js: wasm URL pattern not found');
  return source.replace(WASM_URL_ORIGINAL, WASM_URL_PATCHED);
}

const README = `Xteink Converter
================

Converts ebooks (EPUB, AZW3, AZW, MOBI, PRC, FB2, TXT, HTML and ZIP/RAR/7Z archives
with books inside) into minimal EPUB, XTC or XTCH right in your browser, then uploads
them to the SD card.

How to use
----------
1. On the reader open File Transfer and connect to Wi-Fi (or start the hotspot).
2. Open the address shown on the screen in a browser and go to File Manager.
3. Open the folder where the books should go. The "Xteink book converter" card
   appears on that page.
4. Choose or drop books, archives or whole folders, pick the output format
   and press "Convert and upload".

Nothing is sent to the internet: conversion runs in the browser, files go straight
to the reader. XTC/XTCH pages are rendered for a 528x792 screen (Xteink X3).

Requires Settings > Connectivity > Plugins = Enabled.
`;

const THIRD_PARTY = (root) => [
  'core.js bundles foliate-js mobi.js (MIT) and libarchive.js (MIT).',
  'worker-bundle.js and libarchive.wasm are from libarchive.js (MIT), built on libarchive (BSD).',
  '',
  '--- foliate-js ---',
  readFileSync(join(root, 'vendor', 'FOLIATE-JS-LICENSE.txt'), 'utf8').trim(),
  '',
].join('\n');

export async function buildPlugin({ outDir = PAYLOAD_DIR } = {}) {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });

  await build({
    entryPoints: [join(root, 'plugin', 'main.js')],
    bundle: true,
    minify: true,
    format: 'iife',
    target: ['es2020'],
    legalComments: 'eof',
    define: { __PLUGIN_VERSION__: JSON.stringify(pkg.version) },
    outfile: join(outDir, 'plugin.js'),
  });
  await buildCore({ outdir: outDir, formats: ['iife'], iifeName: 'core.js' });

  const worker = readFileSync(join(root, 'vendor', 'worker-bundle.js'), 'utf8');
  writeFileSync(join(outDir, 'worker-bundle.js'), patchWorker(worker));
  copyFileSync(join(root, 'vendor', 'libarchive.wasm'), join(outDir, 'libarchive.wasm'));
  writeFileSync(join(outDir, 'README.md'), README);
  writeFileSync(join(outDir, 'THIRD_PARTY.txt'), THIRD_PARTY(root));

  const files = ['manifest.json', 'plugin.js', 'core.js', 'worker-bundle.js', 'libarchive.wasm', 'README.md', 'THIRD_PARTY.txt'];
  const manifest = {
    name: PLUGIN_NAME,
    title: 'Xteink Converter',
    description: 'Convert EPUB, MOBI, AZW3, FB2, TXT, HTML and archives to minimal EPUB/XTC/XTCH and upload them from the File Manager.',
    author: pkg.author || 'xteink-processor',
    version: pkg.version,
    mount: 'files',
    files,
  };
  writeFileSync(join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  return { outDir, manifest };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { outDir, manifest } = await buildPlugin();
  console.log(`Plugin ${manifest.name}@${manifest.version} built: ${outDir}`);
}
