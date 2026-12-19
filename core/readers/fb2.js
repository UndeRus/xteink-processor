// Чтиння FB2 (FictionBook 2.x): section/body, примітки, зображення binary, таблиці,
// вірші, цитати, inline-розмітка (a/em/strong/sub/sup/code/style), зовнішні та внутрішні
// посилання, повні метадані.
//
// Результат: синтетичний HTML-документ з data-fmt="1" — normalize зберігає inline-
// розмітку; складні блоки (poem/cite/epigraph/annotation/table/note) позначаються
// data-rich="1" і несуть готовий HTML у карті richHtml; внутрішні посилання
// перевертаються у плейсхолдери @@gozo/@@back, які поправляє writer.
import { UserError, baseName, cleanText, decodeMarkup, escapeXml, parseXml } from '../util.js';
import { t } from '../i18n.js';

const kids = (el, name) => Array.from(el.children).filter(c => c.localName === name);
const first = (root, name) => Array.from(root.getElementsByTagName('*')).find(e => e.localName === name);
const all = (root, name) => Array.from(root.getElementsByTagName('*')).filter(e => e.localName === name);

const xlinkHref = el => {
  for (const a of el.attributes) if (a.localName === 'href') return a.value || '';
  return '';
};
const stripHash = h => (h || '').replace(/^#/, '');
// id якорів — до безпечного токена (літери/цифри/_-.), щоб посилання сходились.
const tok = id => (id || '').replace(/[^\w.-]+/g, '_');
const esc = escapeXml;
const MIME_EXT = m =>
  /jpeg/i.test(m) ? 'jpg' : /png/i.test(m) ? 'png' : /gif/i.test(m) ? 'gif'
  : /svg/i.test(m) ? 'svg' : /webp/i.test(m) ? 'webp' : 'jpg';
const ALIGN = new Set(['left', 'right', 'center']);
const VALIGN = new Set(['top', 'middle', 'bottom']);
const cellStyle = (align, valign) => {
  const s = [];
  if (align && ALIGN.has(align)) s.push(`text-align:${align}`);
  if (valign && VALIGN.has(valign)) s.push(`vertical-align:${valign}`);
  return s.length ? ` style="${s.join(';')}"` : '';
};
// невідомі схеми (javascript: тощо) — тільки текст, href не передається
const SAFE_SCHEME = /^(https?|mailto):/i;

export async function readFb2(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const xml = parseXml(decodeMarkup(bytes));
  if (!xml || xml.documentElement.localName !== 'FictionBook') {
    throw new UserError(t('err.fb2.invalid'));
  }
  const root = xml.documentElement;

  // --- ресурси: якоря-ід + binary-зображення ---
  const anchors = new Set();
  for (const e of Array.from(root.getElementsByTagName('*'))) {
    const id = e.getAttribute('id');
    if (id) anchors.add(id);
  }
  const binaries = new Map();
  for (const b of all(root, 'binary')) {
    const id = b.getAttribute('id');
    if (!id) continue;
    try {
      const b64 = b.textContent.replace(/\s+/g, '');
      const raw = atob(b64);
      const arr = new Uint8Array(raw.length);
      for (let i = 0; i < raw.length; i++) arr[i] = raw.charCodeAt(i);
      binaries.set(id, { bytes: arr, mime: b.getAttribute('content-type') || 'image/jpeg' });
    } catch { /* пошкоджений base64 — пропускаємо */ }
  }

  // --- метадані ---
  const recName = a => {
    if (!a) return '';
    const full = ['first-name', 'middle-name', 'last-name']
      .map(k => cleanText(first(a, k)?.textContent || '')).filter(Boolean).join(' ');
    return full || cleanText(first(a, 'nickname')?.textContent || '');
  };
  const fileAs = a => {
    const last = cleanText(first(a, 'last-name')?.textContent || '');
    if (!last) return '';
    const rest = ['first-name', 'middle-name'].map(k => cleanText(first(a, k)?.textContent || '')).filter(Boolean);
    return rest.length ? `${last}, ${rest.join(' ')}` : last;
  };
  const meta = {
    title: '', author: [], authorFileAs: [], language: '', subjects: [], description: '',
    date: '', publishYear: '', publisher: '', translators: [], series: null,
    identifier: '', source: '', isbn: '',
  };
  const titleInfo = first(root, 'title-info');
  if (titleInfo) {
    meta.title = cleanText(first(titleInfo, 'book-title')?.textContent || '');
    meta.language = cleanText(first(titleInfo, 'lang')?.textContent || '');
    for (const g of kids(titleInfo, 'genre')) {
      const s = cleanText(g.textContent || '');
      if (s) meta.subjects.push(s);
    }
    const kw = cleanText(first(titleInfo, 'keywords')?.textContent || '');
    if (kw) meta.subjects.push(...kw.split(',').map(s => s.trim()).filter(Boolean));
    const ann = first(titleInfo, 'annotation');
    if (ann) meta.description = cleanText(ann.textContent || '');
    const dt = first(titleInfo, 'date');
    if (dt) meta.date = dt.getAttribute('value') || cleanText(dt.textContent || '');
    for (const a of kids(titleInfo, 'author')) {
      const n = recName(a);
      if (n) meta.author.push(n);
      const fa = fileAs(a);
      if (fa) meta.authorFileAs.push(fa);
    }
    for (const a of kids(titleInfo, 'translator')) {
      const n = recName(a);
      if (n) meta.translators.push(n);
    }
    const seq = first(titleInfo, 'sequence');
    if (seq && seq.getAttribute('name')) {
      meta.series = { name: cleanText(seq.getAttribute('name')), index: seq.getAttribute('number') || '' };
    }
  }
  const docInfo = first(root, 'document-info');
  if (docInfo) {
    meta.identifier = cleanText(first(docInfo, 'id')?.textContent || '');
    const src = first(docInfo, 'src-url');
    if (src) meta.source = cleanText(src.textContent || '');
  }
  const pubInfo = first(root, 'publish-info');
  if (pubInfo) {
    meta.publisher = cleanText(first(pubInfo, 'publisher')?.textContent || '');
    meta.publishYear = cleanText(first(pubInfo, 'year')?.textContent || '');
    meta.isbn = cleanText(first(pubInfo, 'isbn')?.textContent || '');
  }

  // --- зображення: перше image в coverpage = обкладинка, решта — за порядком документа ---
  const coverpage = titleInfo && first(titleInfo, 'coverpage');
  const coverEls = coverpage ? kids(coverpage, 'image') : [];
  const seenImgs = new Set();
  const refIds = [];
  for (const img of all(root, 'image')) {
    if (coverEls[0] && img === coverEls[0]) continue; // обкладинка — окремо
    const id = stripHash(xlinkHref(img));
    if (id && binaries.has(id) && !seenImgs.has(id)) { seenImgs.add(id); refIds.push(id); }
  }
  const imageNames = new Map();
  const images = [];
  refIds.forEach((id, i) => {
    const bin = binaries.get(id);
    const name = `img${String(i + 1).padStart(2, '0')}.${MIME_EXT(bin.mime)}`;
    imageNames.set(id, name);
    images.push({ id, name, mediaType: bin.mime, bytes: bin.bytes });
  });

  let cover = null;
  try {
    const cv = coverEls[0] && stripHash(xlinkHref(coverEls[0]));
    const bin = cv && binaries.get(cv);
    if (bin) cover = new Blob([bin.bytes], { type: bin.mime });
  } catch { cover = null; }

  // --- контент: синтетичний HTML-документ ---
  const out = document.implementation.createHTMLDocument('');
  out.documentElement.setAttribute('data-fmt', '1');
  const richHtml = new Map(); // el -> готовий HTML блоку
  const referenced = new Set(); // id, на які є посилання з тексту (для зворотних стрілок)
  const refPlaced = new Set(); // перший маркер кожної цілі отримує id fb2ref-*

  const anchorFor = (id) => (id && anchors.has(id) ? `<a id="fb2-${esc(tok(id))}"></a>` : '');

  const serImage = (el) => {
    const id = stripHash(xlinkHref(el));
    if (!imageNames.has(id)) return '';
    const alt = esc(cleanText(el.getAttribute('alt') || el.getAttribute('title') || ''));
    return `<img src="../images/${imageNames.get(id)}" alt="${alt}"/>`;
  };

  function serInline(node, inLink) {
    let html = '';
    for (const c of node.childNodes) {
      if (c.nodeType === 3) { html += esc(c.nodeValue); continue; }
      if (c.nodeType !== 1) continue;
      const n = c.localName;
      if (n === 'strong' || n === 'emphasis' || n === 'strikethrough' || n === 'sub' || n === 'sup' || n === 'code') {
        const tag = { strong: 'strong', emphasis: 'em', strikethrough: 'del', sub: 'sub', sup: 'sup', code: 'code' }[n];
        html += `<${tag}>${serInline(c, inLink)}</${tag}>`;
      } else if (n === 'style') {
        const nm = tok(c.getAttribute('name') || '').slice(0, 60);
        html += nm ? `<span class="fb2-${esc(nm)}">${serInline(c, inLink)}</span>` : esc(elText(c));
      } else if (n === 'a') {
        html += serLink(c, inLink);
      } else if (n === 'image') {
        if (!inLink) html += serImage(c);
      } else {
        html += serInline(c, inLink); // криві файли: p чи інше всередині инлайна — текст
      }
    }
    return html;
  }

  const elText = (el) => cleanText(el.textContent || '');

  // хвостовий параметр inLink: тег <a> за схемою не вкладений
  function serLink(el, inLink) {
    const href = xlinkHref(el);
    const inner = serInline(el, true);
    if (!href) return inner;
    const clsAttr = /^note$/i.test(el.getAttribute('type') || '') ? ' class="note-ref"' : '';
    if (/^[a-z][a-z0-9+.-]*:/i.test(href)) {
      if (SAFE_SCHEME.test(href)) return inLink ? inner : `<a href="${esc(href)}"${clsAttr}>${inner}</a>`;
      return inner;
    }
    const target = stripHash(href);
    if (!anchors.has(target)) return inner; // бита внутрішня посилання — текст
    referenced.add(target);
    if (inLink) return inner;
    let refId = '';
    if (!refPlaced.has(target)) {
      refPlaced.add(target);
      refId = ` id="fb2ref-${esc(tok(target))}"`;
    }
    return `<a${refId} href="@@goto:${esc(tok(target))}"${clsAttr}>${inner}</a>`;
  }

  function serTable(el) {
    const rows = kids(el, 'tr').map(tr =>
      `<tr${cellStyle(tr.getAttribute('align'))}>` +
      Array.from(tr.children).filter(c => c.localName === 'td' || c.localName === 'th').map(c => {
        const n = c.localName;
        const cs = parseInt(c.getAttribute('colspan'), 10);
        const rs = parseInt(c.getAttribute('rowspan'), 10);
        const attrs = (cs > 1 ? ` colspan="${cs}"` : '') + (rs > 1 ? ` rowspan="${rs}"` : '');
        return `<${n}${attrs}${cellStyle(c.getAttribute('align'), c.getAttribute('valign'))}>${serInline(c, false)}</${n}>`;
      }).join('') + '</tr>').join('');
    return rows ? `<table>${anchorFor(el.getAttribute('id'))}${rows}</table>` : '';
  }

  function serTitle(el) {
    const ps = kids(el, 'p').map(p => serInline(p, false)).filter(Boolean);
    return ps.length ? ps.join('<br/>') : esc(cleanText(el.textContent || ''));
  }

  function serPoem(el) {
    let inner = '';
    for (const c of el.children) {
      const n = c.localName;
      if (n === 'title') {
        const s = serTitle(c);
        if (s) inner += `<p class="poem-title">${s}</p>`;
      } else if (n === 'epigraph') {
        inner += serQuote(c, 'epigraph');
      } else if (n === 'subtitle') {
        const s = serInline(c, false);
        if (s) inner += `<p class="poem-subtitle">${s}</p>`;
      } else if (n === 'stanza') {
        let st = '';
        for (const sc of c.children) {
          const sn = sc.localName;
          if (sn === 'title') {
            const s = serTitle(sc);
            if (s) st += `<p class="poem-title">${s}</p>`;
          } else if (sn === 'subtitle') {
            const s = serInline(sc, false);
            if (s) st += `<p class="poem-subtitle">${s}</p>`;
          } else if (sn === 'v') {
            const s = serInline(sc, false);
            if (s) st += `<p class="poem-lg">${s}</p>`;
          }
        }
        if (st) inner += `<div class="stanza">${st}</div>`;
      } else if (n === 'text-author') {
        const s = serInline(c, false);
        if (s) inner += `<p class="poem-author">${s}</p>`;
      } else if (n === 'date') {
        const d = elText(c);
        if (d) inner += `<p class="poem-date">${esc(d)}</p>`;
      }
    }
    if (!inner) return '';
    return `<div class="poem">${anchorFor(el.getAttribute('id'))}${inner}</div>`;
  }

  // p / poem / cite / subtitle / table / empty-line / text-author (схема epigraph/annotation)
  function serQuote(el, cls) {
    let inner = '';
    for (const c of el.children) {
      const n = c.localName;
      if (n === 'p') {
        const s = serInline(c, false);
        if (s) inner += `<p>${s}</p>`;
      } else if (n === 'poem') {
        inner += serPoem(c);
      } else if (n === 'cite') {
        inner += serQuote(c, 'cite');
      } else if (n === 'subtitle') {
        const s = serInline(c, false);
        if (s) inner += `<p class="subtitle">${s}</p>`;
      } else if (n === 'table') {
        inner += serTable(c);
      } else if (n === 'text-author') {
        const s = serInline(c, false);
        if (s) inner += `<p class="attrib">${s}</p>`;
      } // empty-line пропонуємо
    }
    const id = el.getAttribute('id') || '';
    if (!inner && !(id && anchors.has(id))) return '';
    return `<blockquote class="${cls}">${anchorFor(id)}${inner}</blockquote>`;
  }

  const emitRich = (html) => {
    if (!html) return;
    const wrap = out.createElement('div');
    wrap.setAttribute('data-rich', '1');
    richHtml.set(wrap, html);
    out.body.append(wrap);
  };

  const addParaHtml = (html) => {
    if (!html) return;
    const el = out.createElement('p');
    el.innerHTML = html;
    out.body.append(el);
  };

  const para = (srcEl) => {
    let html = serInline(srcEl, false);
    if (!html.trim()) return;
    const id = srcEl.getAttribute('id');
    if (id) html = anchorFor(id) + html;
    // p/@style — белый список: только text-align (left/left default, right/center)
    const align = (/(?:^|;)\s*text-align\s*:\s*(center|right)\s*(?:;|$)/i.exec(srcEl.getAttribute('style') || '') || [])[1];
    if (align) emitRich(`<p class="fb2-${align.toLowerCase()}">${html}</p>`);
    else addParaHtml(html);
  };

  function walkSection(sec, depth) {
    const titleEl = kids(sec, 'title')[0];
    if (titleEl) {
      const h = out.createElement(`h${Math.min(Math.max(depth, 1), 6)}`);
      const text = cleanText(titleEl.textContent || '').slice(0, 300);
      if (text) { h.textContent = text; out.body.append(h); }
    }
    for (const c of sec.children) {
      const n = c.localName;
      if (n === 'title') continue;
      else if (n === 'section') walkSection(c, depth + 1);
      else if (n === 'epigraph') emitRich(serQuote(c, 'epigraph'));
      else if (n === 'image') addParaHtml(serImage(c));
      else if (n === 'annotation') emitRich(serQuote(c, 'annotation'));
      else if (n === 'p') para(c);
      else if (n === 'poem') emitRich(serPoem(c));
      else if (n === 'subtitle') {
        const s = serInline(c, false);
        if (s) emitRich(`<p class="subtitle">${s}</p>`);
      } else if (n === 'cite') emitRich(serQuote(c, 'cite'));
      else if (n === 'table') emitRich(serTable(c));
      else if (n === 'empty-line') continue; // відступи через CSS
      else if (n === 'text-author') {
        const s = serInline(c, false);
        if (s) emitRich(`<p class="attrib">${s}</p>`);
      } else {
        // криві файли: невідомий елемент — текст як абзац
        const s = serInline(c, false);
        if (s) addParaHtml(`<p>${s}</p>`);
      }
    }
  }

  const bodies = kids(root, 'body');
  // @name — необов'язкова мітка; реальні примітки мають name="notes"/"comments"/…
  // названі інакше ("Содержание" тощо) body — звичайний контент, читаємо як основний.
  const isNotesBody = b => /^(notes|comments?|footnotes|сноски|примечания)$/i.test((b.getAttribute('name') || '').trim());
  for (const body of bodies) {
    if (isNotesBody(body)) continue; // примітки — нижче
    for (const c of body.children) {
      const n = c.localName;
      if (n === 'section') walkSection(c, 1);
      else if (n === 'epigraph') emitRich(serQuote(c, 'epigraph'));
      else if (n === 'image') addParaHtml(serImage(c));
      else if (n === 'title') {
        for (const p of kids(c, 'p')) {
          const s = serInline(p, false);
          if (s) addParaHtml(`<p class="booktitle">${s}</p>`);
        }
      } else if (n === 'p') para(c);
    }
  }

  // --- приміткові body — глава приміток із якорями та зворотними посиланнями ---
  for (const body of bodies) {
    if (!isNotesBody(body)) continue;
    const h = out.createElement('h1');
    h.textContent = t('chapter.notes');
    out.body.append(h);
    const secs = kids(body, 'section');
    if (!secs.length) {
      for (const p of body.children) {
        if (p.localName !== 'p') continue;
        const s = serInline(p, false);
        if (s) emitRich(`<div class="note"><p>${s}</p></div>`);
      }
      continue;
    }
    for (const sec of secs) {
      const rawId = sec.getAttribute('id') || '';
      const labelEl = kids(sec, 'title')[0];
      const label = labelEl ? cleanText(labelEl.textContent || '') : '';
      const ps = kids(sec, 'p');
      let inner = '';
      if (rawId && anchors.has(rawId)) {
        const id = esc(tok(rawId));
        inner += `<a id="fb2-${id}"></a>`;
        if (referenced.has(rawId)) {
          inner += `<a class="note-back" href="@@back:${id}">&#8593;</a> `;
        }
      }
      if (label) inner += `<strong>${esc(label)}.</strong> `;
      let any = false;
      if (ps.length) {
        for (const p of ps) {
          const s = serInline(p, false);
          if (s) { inner += `<p>${s}</p>`; any = true; }
        }
      } else {
        const text = esc(elText(sec).slice(0, 20000));
        if (text) { inner += `<p>${text}</p>`; any = true; }
      }
      // примітка без тексту, але з посиланням на неї — залишаємо якір, щоб посилання працювало
      if (!any && !inner.includes('<a id="fb2-')) continue;
      emitRich(`<div class="note">${inner}</div>`);
    }
  }

  if (!out.body.textContent.trim()) throw new UserError(t('err.fb2.empty'));

  return {
    meta,
    cover,
    images,
    docs: [{ href: 'book.fb2', doc: out, richHtml }],
    toc: [],
    tocDocHrefs: new Set(),
    fallbackTitle: meta.title || baseName(file.name),
  };
}
