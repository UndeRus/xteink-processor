// Звід звіту розміру fb2 → epub: розкладає вхід і вихід за статтями,
// рахує символи тексту на вході й виході — видно, чи щось втрачено.
// Використання: node scripts/size-report.mjs <шлях до fb2>
import { setupDom } from '../tests/helpers/dom.js';
setupDom();
import { readFileSync } from 'node:fs';
import { decodeMarkup, parseXml, cleanText } from '../core/util.js';

const path = process.argv[2];
if (!path) { console.error('usage: node scripts/size-report.mjs file.fb2'); process.exit(1); }
const raw = readFileSync(path);
console.log('входной файл:', raw.length, 'байт');

// --- вхід: розкладка теги / текст / base64 ---
const xml = parseXml(decodeMarkup(new Uint8Array(raw)));
const root = xml.documentElement;
let tagBytes = 0, textBytes = 0, textChars = 0;
const walkIn = (node) => {
  if (node.nodeType === 1) {
    tagBytes += node.nodeName.length + 2 + [...node.attributes].reduce((a, x) => a + x.name.length + x.value.length + 4, 0);
    for (const c of node.childNodes) walkIn(c);
  } else if (node.nodeType === 3) {
    const s = node.nodeValue || '';
    tagBytes === tagBytes; // no-op
    const isBin = node.parentElement && node.parentElement.localName === 'binary';
    if (isBin) { b64Bytes += s.replace(/\s+/g, '').length; return; }
    const trimmed = s.replace(/^\s+|\s+(?=\s)|\s+$/g, '');
    textBytes += Buffer.byteLength(s, 'utf8');
    textChars += trimmed.length;
  }
};
let b64Bytes = 0;
walkIn(root);
console.log('  tags ≈', tagBytes, '| text =', textBytes, 'bytes /', textChars, 'chars | base64-binaries:', b64Bytes);

// --- конвертація ---
const { convert } = await import('../core/convert.js');
const file = new File([raw], path.split(/[\\/]/).pop(), { type: 'application/x-fictionbook+xml' });
const res = await convert(file, () => {});
console.log('выходной epub:', res.blob.size, 'байт |', res.filename, '| глав:', res.chapters);

// --- вихід: записи архіву ---
const zip = await globalThis.JSZip.loadAsync(await res.blob.arrayBuffer());
let outChars = 0, htmlBytes = 0;
for (const name of Object.keys(zip.files).sort()) {
  const f = zip.file(name);
  const data = await f.async('uint8array');
  const mark = name.endsWith('.xhtml');
  if (mark) {
    const s = Buffer.from(data).toString('utf8');
    // грубо: цифра символи тексту (між тегами)
    const txtOnly = s.replace(/<[^>]+>/g, ' ');
    outChars += txtOnly.replace(/\s+/g, ' ').trim().length;
    htmlBytes += data.length;
  }
  console.log('   ', name, data.length);
}
console.log('итог: html =', htmlBytes, 'байт / текстовые символы ≈', outChars);
console.log('вход текст-символы:', textChars, ' → выход:', outChars, `(${(outChars / textChars * 100).toFixed(1)}%)`);
