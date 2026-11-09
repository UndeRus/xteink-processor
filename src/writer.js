// Dựng EPUB 2.0.1 bằng JSZip: глави з rich-абзацами (текст/розмітка/блоки), CSS,
// зображення, повна мета OPF, вкладений NCX і розв'язання внутрішніх посилань fb2
// (@@goto:/@@back: → href на файл глави з якорем).
import { escapeXml } from './util.js';

const XHTML_HEAD =
  '<?xml version="1.0" encoding="utf-8"?>\n' +
  '<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.1//EN" "http://www.w3.org/TR/xhtml11/DTD/xhtml11.dtd">\n' +
  '<html xmlns="http://www.w3.org/1999/xhtml">';
const CSS_LINK = '<link rel="stylesheet" type="text/css" href="../styles.css"/>';

const STYLES =
  'body{margin:5% 6%}\n' +
  'h1{font-size:1.5em;margin:.6em 0}\n' +
  'h2{font-size:1.25em}\nh3,h4,h5,h6{font-size:1.1em}\n' +
  'p{margin:0 0 .6em 0}\n' +
  'p.subtitle,p.poem-title,p.poem-subtitle{font-style:italic}\n' +
  'blockquote.epigraph,blockquote.annotation{margin:.5em 2em;font-size:.9em}\n' +
  'blockquote.cite{margin:.5em 1.5em .5em 2.5em;border-left:.2em solid #999;padding-left:1em}\n' +
  'p.attrib{font-style:italic;text-align:right}\n' +
  'div.poem{margin:.6em 2em}\ndiv.stanza{margin-bottom:.8em}\n' +
  'p.poem-lg{margin:0}\np.poem-date{font-style:italic;text-align:right}\n' +
  'p.booktitle{text-align:center;font-size:1.2em}\n' +
  'p.fb2-center{text-align:center}\np.fb2-right{text-align:right}\n' +
  'div.note{font-size:.9em;margin-bottom:.6em}\n' +
  'a.note-ref,a.note-back{text-decoration:none}\n' +
  'table{border-collapse:collapse;margin:.6em 0}\ntd,th{padding:.1em .3em}\n' +
  'th{font-weight:bold}\n' +
  'span.fb2-code,span.fb2-Code{font-family:monospace}\n' +
  'img{max-width:100%}\n';

function uuid() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map(x => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

export function chapterFile(i) {
  return `ch${String(i + 1).padStart(3, '0')}.xhtml`;
}

/** Глава-абзац → XHTML: рядок | {p, html} | {h, level} | {b, html}. */
function paraHtml(p) {
  if (typeof p === 'string') return `<p>${escapeXml(p)}</p>`;
  if (p.t === 'h') {
    const lv = Math.min(Math.max(p.level || 2, 2), 6);
    return `<h${lv}>${escapeXml(p.text || '')}</h${lv}>`;
  }
  if (p.t === 'b') return p.html || '';
  return `<p>${p.html || escapeXml(p.text || '')}</p>`;
}

const ANCHOR_RE = /<a id="(fb2-[\w.-]+)"/g;
const REF_RE = /<a id="(fb2ref-[\w.-]+)"/g;

/** Внутрішні посилання fb2: @@goto:X → файл глави з якорем fb2-X,
 * @@back:X → файл глави з першим маркером-посиланням fb2ref-X. */
function resolveLinks(chapters) {
  const loc = new Map(); // fb2-X / fb2ref-X → індекс глави
  chapters.forEach((c, k) => {
    for (const p of c.paras) {
      const html = typeof p === 'string' ? '' : (p.html || '');
      if (!html) continue;
      for (const m of html.matchAll(ANCHOR_RE)) if (!loc.has(m[1])) loc.set(m[1], k);
      for (const m of html.matchAll(REF_RE)) if (!loc.has(m[1])) loc.set(m[1], k);
    }
  });
  chapters.forEach((c, k) => {
    for (const p of c.paras || []) {
      if (typeof p === 'string' || !p.html || !p.html.includes('@@')) continue;
      let h = p.html;
      h = h.replace(/href="@@goto:([\w.-]+)"/g, (m0, id) => hrefFor(loc, `fb2-${id}`, k));
      h = h.replace(/href="@@back:([\w.-]+)"/g, (m0, id) => hrefFor(loc, `fb2ref-${id}`, k));
      p.html = h;
    }
  });
}

function hrefFor(loc, key, from) {
  const at = loc.get(key);
  if (at == null) return ''; // ціль не збереглась — забираємо href, лишається текст
  const frag = `#${key}`;
  const href = at === from ? frag : `${chapterFile(at)}${frag}`;
  return `href="${escAttr(href)}"`;
}

const escAttr = s => escapeXml(s);

/**
 * @param {{title:string, author:string[], language:string}} meta
 * @param {{title:string, paras:(string|{t:string,text?:string,html?:string,level?:number})[]}[]} chapters
 * @param {Uint8Array|null} coverJpeg
 * @param {{name:string, mediaType:string, bytes:Uint8Array}[]} images
 * @returns {Promise<Blob>}
 */
export async function writeEpub(meta, chapters, coverJpeg, images = []) {
  resolveLinks(chapters);
  const JSZip = globalThis.JSZip;
  const zip = new JSZip();
  const NOF = { createFolders: false };
  zip.file('OEBPS/styles.css', STYLES, NOF);
  const uid = meta.identifier ? String(meta.identifier) : `urn:uuid:${uuid()}`;
  const title = meta.title || 'Không có tiêu đề';
  const lang = /^[A-Za-z]{2,3}(-[A-Za-z0-9]+)*$/.test(meta.language || '') ? meta.language : 'vi';

  zip.file('mimetype', 'application/epub+zip', { compression: 'STORE', createFolders: false });
  zip.file('META-INF/container.xml',
    '<?xml version="1.0" encoding="utf-8"?>\n' +
    '<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">' +
    '<rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>' +
    '</container>', NOF);

  chapters.forEach((c, i) => {
    const t = escapeXml(c.title);
    const body = (c.paras || []).map(paraHtml).join('\n');
    zip.file(`OEBPS/text/${chapterFile(i)}`,
      `${XHTML_HEAD}<head><title>${t}</title>${CSS_LINK}</head>\n<body><h1>${t}</h1>\n${body}\n</body></html>\n`, NOF);
  });

  images.forEach((im, i) => {
    zip.file(`OEBPS/images/${im.name}`, im.bytes, NOF);
  });
  if (coverJpeg) zip.file('OEBPS/images/cover.jpg', coverJpeg, NOF);

  const manifest = ['<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>',
    '<item id="css" href="styles.css" media-type="text/css"/>'];
  const spine = [];
  chapters.forEach((_, i) => {
    manifest.push(`<item id="ch${i + 1}" href="text/${chapterFile(i)}" media-type="application/xhtml+xml"/>`);
    spine.push(`<itemref idref="ch${i + 1}"/>`);
  });
  images.forEach((im, i) => {
    manifest.push(`<item id="img${i + 1}" href="images/${escapeXml(im.name)}" media-type="${escapeXml(im.mediaType)}"/>`);
  });
  if (coverJpeg) manifest.push('<item id="cover-image" href="images/cover.jpg" media-type="image/jpeg"/>');

  const authors = (meta.author || []).filter(Boolean)
    .map((a, i) => {
      const fa = (meta.authorFileAs || [])[i];
      return `<dc:creator opf:role="aut"${fa && fa !== a ? ` opf:file-as="${escapeXml(fa)}"` : ''}>${escapeXml(a)}</dc:creator>`;
    }).join('');
  const contributors = (meta.translators || []).filter(Boolean)
    .map(a => `<dc:contributor opf:role="trl">${escapeXml(a)}</dc:contributor>`).join('');
  const extraMeta = [
    ...(meta.subjects || []).filter(Boolean).map(s => `<dc:subject>${escapeXml(s)}</dc:subject>`),
    meta.description ? `<dc:description>${escapeXml(meta.description)}</dc:description>` : '',
    meta.date ? `<dc:date opf:event="publication">${escapeXml(String(meta.date))}</dc:date>` : '',
    meta.publishYear ? `<dc:date opf:event="original-publication">${escapeXml(String(meta.publishYear))}</dc:date>` : '',
    meta.publisher ? `<dc:publisher>${escapeXml(meta.publisher)}</dc:publisher>` : '',
    meta.source ? `<dc:source>${escapeXml(meta.source)}</dc:source>` : '',
    meta.isbn ? `<dc:identifier id="isbn">urn:isbn:${escapeXml(String(meta.isbn))}</dc:identifier>` : '',
    meta.series && meta.series.name
      ? `<meta name="calibre:series" content="${escapeXml(meta.series.name)}"/>` +
        (meta.series.index ? `<meta name="calibre:series_index" content="${escapeXml(String(meta.series.index))}"/>` : '')
      : '',
  ].join('');

  zip.file('OEBPS/content.opf',
    '<?xml version="1.0" encoding="utf-8"?>\n' +
    '<package xmlns="http://www.idpf.org/2007/opf" version="2.0" unique-identifier="bookid">' +
    '<metadata xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf">' +
    `<dc:title>${escapeXml(title)}</dc:title>${authors}${contributors}<dc:language>${escapeXml(lang)}</dc:language>` +
    `<dc:identifier id="bookid">${escapeXml(uid)}</dc:identifier>` +
    (coverJpeg ? '<meta name="cover" content="cover-image"/>' : '') +
    extraMeta +
    '</metadata>' +
    `<manifest>${manifest.join('')}</manifest>` +
    `<spine toc="ncx">${spine.join('')}</spine></package>\n`, NOF);

  let play = 0;
  const navPoints = chapters.map((c, i) => {
    play++;
    let xml = `<navPoint id="np${play}" playOrder="${play}">` +
      `<navLabel><text>${escapeXml(c.title)}</text></navLabel>` +
      `<content src="text/${chapterFile(i)}"/>`;
    // вложенный NCX: заголовки уровня 2 внутри главы
    const seen = new Set();
    for (const p of c.paras || []) {
      if (typeof p === 'string' || p.t !== 'h' || (p.level || 0) !== 2) continue;
      const label = escapeXml(p.text || '');
      if (!label || seen.has(label)) continue;
      seen.add(label);
      play++;
      xml += `<navPoint id="np${play}" playOrder="${play}">` +
        `<navLabel><text>${label}</text></navLabel>` +
        `<content src="text/${chapterFile(i)}"/></navPoint>`;
    }
    return xml + '</navPoint>';
  }).join('\n');
  zip.file('OEBPS/toc.ncx',
    '<?xml version="1.0" encoding="utf-8"?>\n' +
    '<!DOCTYPE ncx PUBLIC "-//NISO//DTD ncx 2005-1//EN" "http://www.daisy.org/z3986/2005/ncx-2005-1.dtd">\n' +
    '<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1"><head>' +
    `<meta name="dtb:uid" content="${escapeXml(uid)}"/><meta name="dtb:depth" content="1"/>` +
    '<meta name="dtb:totalPageCount" content="0"/><meta name="dtb:maxPageNumber" content="0"/></head>' +
    `<docTitle><text>${escapeXml(title)}</text></docTitle><navMap>\n${navPoints}\n</navMap></ncx>\n`, NOF);

  return zip.generateAsync({
    type: 'blob',
    mimeType: 'application/epub+zip',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  });
}
