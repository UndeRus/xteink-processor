import { renderXtcPages } from './xtcRender.js';
import { buildXtc } from './xtcWriter.js';
import { buildOutputName, cleanText } from './util.js';

export async function buildXtcBlob(book, chapters, opts, grayscale, fallbackName = '') {
  const pages = await renderXtcPages(chapters, opts, grayscale);
  const rawTitle = cleanText(book.meta.title || '');
  const title = rawTitle || book.fallbackTitle || '';
  const author = (book.meta.author || []).filter(Boolean);
  const language = book.meta.language || '';
  const data = buildXtc(pages, { title, author: author.join(', '), language, chapters: [], grayscale });
  const ext = grayscale ? 'xtch' : 'xtc';
  const filename = buildOutputName({ title: rawTitle, author, fallback: fallbackName, ext });
  return { blob: new Blob([data], { type: 'application/octet-stream' }), filename, chapters: chapters.length, pages: pages.length };
}
