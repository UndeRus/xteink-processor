// fb2 → epub: посилання, сноски, стилі, таблиці, вірші, цитати, мета та ім'я файлу.
import { setupDom } from './helpers/dom.js';
setupDom();
import test from 'node:test';
import assert from 'node:assert/strict';

const { convert } = await import('../core/convert.js');

const FB2 = `<?xml version="1.0" encoding="utf-8"?>
<FictionBook xmlns="http://www.gribuser.ru/xml/fictionbook/2.0" xmlns:xlink="http://www.w3.org/1999/xlink">
<description>
<title-info>
<genre>sf_fantasy</genre>
<author><first-name>Ivan</first-name><middle-name>P</middle-name><last-name>Testov</last-name></author>
<book-title>The Novel About Everything</book-title>
<annotation><p>About this novel with notes and links.</p></annotation>
<keywords>test, fiction</keywords>
<date value="1863-01-01">1863-1867</date>
<lang>ru</lang>
<translator><first-name>T</first-name><last-name>Interpreter</last-name></translator>
<sequence name="Great Series" number="2"/>
<coverpage><image type="simple" xlink:href="#coverimg"/></coverpage>
</title-info>
<document-info>
<author><nickname>DocMaker</nickname></author>
<id>DOC-ID-42</id><version>1.1</version>
<src-url>http://example.org/source</src-url>
</document-info>
<publish-info><publisher>Best Press</publisher><year>2003</year><isbn>978-1-234-56789-0</isbn></publish-info>
</description>
<body>
<epigraph><p>Knowledge is power.</p><text-author>Francis Bacon</text-author></epigraph>
<section>
<title><p>Chapter One</p></title>
<p>Begin text with <strong>bold</strong> and <emphasis>italic</emphasis> and external <a xlink:type="simple" xlink:href="http://example.org/">site</a> link done.</p>
<p>See the footnote <a type="note" xlink:href="#note1">1</a> here.</p>
<p>Pointer <a xlink:href="#px">upward</a> done.</p>
<table><tr><th align="center">N</th><th>Value</th></tr><tr><td align="right" colspan="2">wide cell</td></tr></table>
<poem><stanza><v>Rose is a flower</v><v>Line two of the stanza</v></stanza><text-author>Night author</text-author></poem>
<cite><p>Quoted citation text.</p><text-author>Cite author</text-author></cite>
<p id="px">Target paragraph for internal link.</p>
<section><title><p>Subsection</p></title><p>Fancy <style name="Code">monospace pretty</style>, <strikethrough>gone</strikethrough>, <sub>low</sub><sup>high</sup> and <code>x=1</code>.</p></section>
</section>
</body>
<body name="notes"><section id="note1"><title>1</title><p>The complete footnote text lives here.</p></section></body>
<binary id="coverimg" content-type="image/jpeg">aGVsbG8=</binary>
</FictionBook>`;

async function convertFb2(xml, options = {}) {
  const file = new File([xml], 'raw_ibook.fb2', { type: 'application/x-fictionbook+xml' });
  return convert(file, () => {}, options);
}

const zipByText = {}; // временный кеш текстов между тестами в одном прогоне
async function epubTexts(blob) {
  const zip = await globalThis.JSZip.loadAsync(await blob.arrayBuffer());
  const out = {};
  for (const name of Object.keys(zip.files)) {
    if (!/\.x?html?$|\.opf$|\.ncx$|\.css$/.test(name)) continue;
    out[name.replace(/\\/g, '/')] = await zip.file(name).async('string');
  }
  return { zip, out };
}

test('fb2 filename uses Author - Title and no xte suffix', async () => {
  const res = await convertFb2(FB2);
  assert.strictEqual(res.filename, 'Ivan P Testov - The Novel About Everything.epub');
});

test('fb2 xtc filename follows same rules', async () => {
  const res = await convertFb2(FB2, { outputFormat: 'xtc' });
  assert.strictEqual(res.filename, 'Ivan P Testov - The Novel About Everything.xtc');
});

test('fb2 keeps external links and inline styles in chapters', async () => {
  const { out } = await epubTexts((await convertFb2(FB2)).blob);
  const texts = Object.values(out).join('\n');
  assert.match(texts, /<a href="http:\/\/example\.org\/">site<\/a>/);
  assert.match(texts, /<strong>bold<\/strong>/);
  assert.match(texts, /<em>italic<\/em>/);
  assert.match(texts, /<span class="fb2-Code">monospace pretty<\/span>/);
  assert.match(texts, /<del>gone<\/del>/);
  assert.match(texts, /<sub>low<\/sub>/);
  assert.match(texts, /<sup>high<\/sup>/);
  assert.match(texts, /<code>x=1<\/code>/);
});

test('fb2 tables, poems, cites, epigraphs become structured XHTML', async () => {
  const { out } = await epubTexts((await convertFb2(FB2)).blob);
  const texts = Object.values(out).join('\n');
  assert.match(texts, /<th style="text-align:center">N<\/th>/);
  assert.match(texts, /<td colspan="2" style="text-align:right">wide cell<\/td>/);
  assert.match(texts, /<div class="poem">/);
  assert.match(texts, /<div class="stanza">/);
  assert.match(texts, /<p class="poem-lg">Rose is a flower<\/p>/);
  assert.match(texts, /<p class="poem-author">Night author<\/p>/);
  assert.match(texts, /<blockquote class="cite">/);
  assert.match(texts, /<p class="attrib">Cite author<\/p>/);
  assert.match(texts, /<blockquote class="epigraph">/);
});

test('fb2 note markers resolve to notes chapter and notes link back', async () => {
  const { out } = await epubTexts((await convertFb2(FB2)).blob);
  const texts = Object.values(out).join('\n');
  // маркер у тексті → файл глави приміток з якорем
  assert.match(texts, /href="ch\d+\.xhtml#fb2-note1"[^>]*>1<\/a>/);
  // глава приміток: заголовок, якір, номер, текст, зворотна стрілка на перший маркер
  assert.match(texts, /<h1>(Notes|Примечания|Chú thích)<\/h1>/);
  assert.match(texts, /<a id="fb2-note1"><\/a>/);
  assert.match(texts, /<strong>1\.<\/strong> <p>The complete footnote text/);
  assert.match(texts, /class="note-back" href="ch\d+\.xhtml#fb2ref-note1"/);
  // внутрішня ссылка на параграф px — якір плейсхолдера злиті
  assert.match(texts, /<a id="fb2ref-px" href="#fb2-px">upward<\/a>/);
  assert.match(texts, /<a id="fb2-px"><\/a>Target paragraph/);
});

test('fb2 metadata goes to OPF (genres, annotation, dates, series, ids)', async () => {
  const { zip, out } = await epubTexts((await convertFb2(FB2)).blob);
  const opf = out['OEBPS/content.opf'];
  assert.ok(opf);
  assert.match(opf, /<dc:creator opf:role="aut" opf:file-as="Testov, Ivan P">Ivan P Testov<\/dc:creator>/);
  assert.match(opf, /<dc:subject>sf_fantasy<\/dc:subject>/);
  assert.match(opf, /<dc:subject>test<\/dc:subject>/);
  assert.match(opf, /<dc:subject>fiction<\/dc:subject>/);
  assert.match(opf, /<dc:description>About this novel with notes and links\.<\/dc:description>/);
  assert.match(opf, /<dc:date opf:event="publication">1863-01-01<\/dc:date>/);
  assert.match(opf, /<dc:date opf:event="original-publication">2003<\/dc:date>/);
  assert.match(opf, /<dc:publisher>Best Press<\/dc:publisher>/);
  assert.match(opf, /<dc:contributor opf:role="trl">T Interpreter<\/dc:contributor>/);
  assert.match(opf, /<dc:source>http:\/\/example\.org\/source<\/dc:source>/);
  assert.match(opf, /<dc:identifier id="bookid">DOC-ID-42<\/dc:identifier>/);
  assert.match(opf, /<dc:identifier id="isbn">urn:isbn:978-1-234-56789-0<\/dc:identifier>/);
  assert.match(opf, /<meta name="calibre:series" content="Great Series"\/>/);
  assert.match(opf, /<meta name="calibre:series_index" content="2"\/>/);
  // не используются ресурсы без ссылок: coverimg не попал в манифест
  assert.ok(!Object.keys(zip.files).includes('OEBPS/images/img01.jpg'));
});

test('fb2 nested NCX includes second-level headings', async () => {
  const { out } = await epubTexts((await convertFb2(FB2)).blob);
  const ncx = out['OEBPS/toc.ncx'];
  assert.match(ncx, /<navPoint id="np\d+"[\s\S]*?<content src="text\/ch\d+\.xhtml"\/>\s*<navPoint[\s\S]*?<text>Subsection<\/text>/);
});

test('fb2 without meta falls back to source file name', async () => {
  const minimal = `<?xml version="1.0" encoding="utf-8"?>
<FictionBook xmlns="http://www.gribuser.ru/xml/fictionbook/2.0" xmlns:xlink="http://www.w3.org/1999/xlink">
<body><section><p>Just plain text only.</p></section></body>
</FictionBook>`;
  const res = await convertFb2(minimal);
  assert.strictEqual(res.filename, 'raw_ibook.epub');
  const { out } = await epubTexts(res.blob);
  const texts = Object.values(out).join('\n');
  assert.match(texts, /Just plain text only\./);
});
