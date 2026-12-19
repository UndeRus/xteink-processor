# Xteink Processor

Converts ebooks into minimal EPUB 2.0.1, XTC or XTCH files for the Xteink X3 e-reader.
Everything runs locally in the browser: files are never uploaded anywhere.

The project ships in three forms that share one conversion core:

| Form | Where | Purpose |
| --- | --- | --- |
| **Web app** (PWA) | `index.html`, `app.js` | Convert files in any browser, download the result, works offline |
| **CrossPoint plugin** | `xteink-converter.crosspoint-plugin/` | Convert books from the CrossPoint File Manager on the reader and upload them straight to the SD card |
| **Core library** | `core/`, `dist-core/` | Reusable ES module / IIFE bundle for other projects |

## Features

- **Input formats:** EPUB, AZW3, AZW, MOBI, PRC, FB2, TXT, HTML / HTM / XHTML
- **Archives:** ZIP, RAR, 7Z, TAR, TGZ, GZ. A book inside an archive is picked from a list; archives with several books are processed as a batch.
- **Output formats:**
  - `EPUB`: EPUB 2.0.1, one `.xhtml` file per chapter, `toc.ncx` navigation, optional cover
  - `XTC` / `XTCH`: pre-rendered pages for a 528×792 screen (XTCH is grayscale)
  - `EPUB + XTC`: both from a single parse of the book
- **Batch mode:** choose or drop a whole folder; files are converted one after another, results are kept in IndexedDB, you can download everything as one ZIP and retry only the failed items.
- **Cover:** fitted into 528×792 (aspect ratio kept, never enlarged), converted to grayscale, saved as JPEG at quality 0.4.
- **Typography (XTC/XTCH):** font size, line height, margins and font family (serif, sans-serif, monospace).
- **Languages:** Vietnamese, English, Russian.
- **Output file name:** `<author> - <title>.<ext>`. If the book has no author, `<title>.<ext>`; if there is no metadata, the original file name is used.

### What the EPUB output keeps and drops

The output is deliberately minimal for low-memory readers:

- Body content is limited to `<h1>` (chapter title) and `<p>` elements without attributes.
- No CSS, no inline styles, no links, no images except the cover.
- Table of contents pages inside the book are removed. If the source has no usable TOC, one is generated from the detected chapters.
- Drop caps (an image letter at the start of a paragraph) are replaced with the plain letter when it can be recognised, otherwise the image is removed.
- Very long chapters (over about 150,000 characters) are split into parts such as "Chapter (2)".

### Limitations

- DRM-protected books cannot be converted. The app reports this explicitly.
- Only text is preserved in EPUB output; footnote links, images and formatting are flattened.
- Cover detection relies on the metadata commonly used by each format; books without a cover are converted without one.

## Using the web app

### Run locally

No build step is required. Serve the project root with any static server, for example:

```sh
python3 -m http.server 8000
# open http://localhost:8000
```

### Deploy to GitHub Pages

1. Push the repository to GitHub. The `.nojekyll` file is already in place and all paths are relative, so the app works under a `/<repo>/` subpath.
2. In the repository, go to **Settings → Pages**, choose **Deploy from a branch**, select `main` and the `/ (root)` folder.
3. Open `https://<user>.github.io/<repo>/`. The first visit needs network access so the service worker can cache every asset. After that the app shows "Ready offline" and works without a connection.

When you change any cached file, bump `VERSION` in `sw.js` so users receive the new version. If you add a new file that the app loads, add it to the `ASSETS` list in `sw.js` as well.

### Deploy with Docker

```sh
docker compose up --build
# open http://localhost:8080
```

The Dockerfile runs the test suite and the build in a Node 22 stage, then serves the `dist/` folder with nginx.

## Using the CrossPoint plugin

The plugin lets you convert books from the File Manager page of a CrossPoint-firmware reader.

1. On the reader, open **File Transfer** and connect to Wi-Fi (or start the hotspot). Make sure **Settings → Connectivity → Plugins** is set to **Enabled**.
2. Open the address shown on the screen in a browser and go to **File Manager**.
3. Open the folder where the books should go. The "Xteink book converter" card appears on that page.
4. Choose or drop books, archives or whole folders, select the output format and press **Convert and upload**.

Conversion happens in your browser; the converted files go directly to the reader. Uploads use the device's WebSocket endpoint (HTTP port + 1) and fall back to HTTP `POST /upload` when it is unavailable. Files are uploaded one at a time, because the device serves a single connection at a time.

The plugin folder is the plugin payload: `manifest.json`, `plugin.js` (UI), `core.js` (conversion core, IIFE), `worker-bundle.js` and `libarchive.wasm` (archive support). Rebuild it with `npm run build:plugin`.

## Using the core library

The core has no UI and needs a browser-like environment with `DOMParser`, a canvas (`OffscreenCanvas` or `<canvas>`) and a global `JSZip`.

```js
import { configure, convert } from './core/index.js';

// Point the core at the libarchive worker (needed for archive support).
configure({ archiveWorkerUrl: 'vendor/worker-bundle.js' });

const { blob, filename, chapters, hasCover } = await convert(file, (message, fraction) => {
  console.log(message, fraction);
}, {
  outputFormat: 'xtc', // 'epub' | 'xtc' | 'xtch'
  typography: { fontSize: 20, lineHeight: 1.4, marginTop: 40, marginBottom: 40, marginLeft: 40, marginRight: 40, fontFamily: 'serif' },
});
```

Other exports from `core/index.js` include `prepareBook` and `writeOutputs` (parse once, write several formats), `runBatch`, `collectFromDataTransfer`, `collectFromFileList`, `buildBatchZip`, `createIdbStore`, the archive helpers and the i18n helpers (`t`, `setLang`, `getLang`, `addMessages`).

Built bundles:

- `dist-core/xteink-core.mjs`: ES module, available as the `xteink-processor/bundle` export
- `dist-core/xteink-core.iife.js`: IIFE exposing the global `XteinkCore`

## Development

Requirements: Node.js 22 or newer and npm.

```sh
npm install
npm test                 # node --test over tests/**/*.test.js
npm run build            # static site -> dist/
npm run build:core       # core bundles -> dist-core/
npm run build:plugin     # plugin payload -> xteink-converter.crosspoint-plugin/
npm run dev:crosspoint   # mock CrossPoint File Manager -> http://localhost:8090/files
npm run preview          # serve dist/ on http://localhost:8080 (via http-server)
```

The CrossPoint mock (`scripts/dev-crosspoint.mjs`) reproduces the endpoints the plugin needs: the File Manager page, `/api/plugins`, `/plugin`, `/api/files`, `/download`, `/upload`, and the WebSocket upload on the next port. It stores files in `.dev-sd/` by default; set `CP_SD` to use another folder. Run `npm run build:plugin` first so the plugin payload exists.

### Project structure

```
index.html, app.js, app.css     Web app UI
sw.js                           Service worker: versioned, precaches all assets (cache-first)
manifest.webmanifest, icons/    PWA manifest and icons
core/
  index.js                      Public API of the conversion core
  config.js                     Runtime configuration (archive worker URL)
  convert.js                    Orchestration: read -> normalize -> write
  normalize.js                  Chapter detection, flattening, drop-cap handling, TOC
  cover.js                      Cover resize, grayscale, JPEG encoding
  writer.js                     EPUB 2.0.1 packaging (JSZip)
  xtc.js, xtcRender.js,         XTC/XTCH rendering and file format
  xtcCodec.js, xtcWriter.js
  batch.js, store.js            Batch queue, results storage (IndexedDB or memory)
  archive.js                    ZIP/RAR/7Z/TAR archive access via libarchive
  readers/                      epub.js, mobi.js, fb2.js, html.js, txt.js
  i18n.js                       vi / en / ru strings
plugin/                         CrossPoint plugin source (main.js, upload.js, i18n.js)
scripts/                        Build scripts, CrossPoint mock, size report
tests/                          Unit tests and fixtures
vendor/                         Third-party libraries (see vendor/README.md)
xteink-converter.crosspoint-plugin/   Built plugin payload
dist/, dist-core/               Build output (git-ignored)
fonts-out/                      Noto Sans SC font archive (not used by the build)
Dockerfile, docker-compose.yml, nginx.conf   Container deployment
```

## Third-party software

- [JSZip](https://github.com/Stuk/jszip) 3.10.1, MIT (`vendor/jszip.min.js`)
- [foliate-js](https://github.com/johnfactotum/foliate-js) `mobi.js`, MIT (`vendor/foliate-mobi.js`, with a small local patch marked `LOCAL PATCH`; see `vendor/FOLIATE-JS-LICENSE.txt`)
- libarchive.js, MIT, built on libarchive (BSD) (`vendor/worker-bundle.js`, `vendor/libarchive.wasm`)

See `vendor/README.md` and `xteink-converter.crosspoint-plugin/THIRD_PARTY.txt` for details.
