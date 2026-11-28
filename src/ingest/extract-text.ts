import type { Block, ExtractResult } from './blocks';

const BULLET = /^\s*([•●▪■◦○·‣\-*–]|\(?[a-z]\)|\(?\d{1,2}[.)])\s+/;

/** Plain text / Markdown. Form-feed characters are treated as page breaks. */
export function extractPlain(text: string, markdown = false): ExtractResult {
  const t = text.replace(/\r\n?/g, '\n');
  const hasPages = t.includes('\f');
  const blocks: Block[] = [];
  const meta: ExtractResult['meta'] = {};
  let page = 1;
  for (const pageText of t.split('\f')) {
    const paras = pageText.split(/\n\s*\n/);
    for (const raw of paras) {
      const lines = raw.split('\n').map((l) => l.trimEnd()).filter((l) => l.trim());
      if (!lines.length) continue;
      let buf: string[] = [];
      let list: string[] = [];
      const pg = hasPages ? page : null;
      const flushBuf = () => {
        if (!buf.length) return;
        let s = '';
        for (const l of buf) s = s.endsWith('-') && /^[a-z]/.test(l.trim()) ? s.slice(0, -1) + l.trim() : s + (s ? ' ' : '') + l.trim();
        const emphasis = markdown ? [...s.matchAll(/\*\*([^*]+)\*\*|__([^_]+)__/g)].map((m) => (m[1] || m[2]).trim()) : [];
        if (markdown) s = s.replace(/\*\*|__/g, '').replace(/(^|\s)[*_]([^*_]+)[*_]/g, '$1$2').replace(/`/g, '');
        blocks.push({ kind: 'para', text: s, page: pg, emphasis });
        buf = [];
      };
      const flushList = () => {
        if (!list.length) return;
        blocks.push({ kind: 'list', text: list.join('\n'), items: list.slice(), page: pg });
        list = [];
      };
      for (const line of lines) {
        const md = markdown ? line.match(/^(#{1,6})\s+(.*)$/) : null;
        if (md) {
          flushBuf();
          flushList();
          const lvl = md[1].length;
          if (lvl === 1 && !meta.title && !blocks.length) meta.title = md[2].trim();
          else blocks.push({ kind: 'heading', text: md[2].replace(/[*_`]/g, '').trim(), level: lvl, page: pg, source: 'markdown' });
          continue;
        }
        const b = BULLET.exec(line);
        if (b && line.trim().length > b[0].trim().length + 1) {
          flushBuf();
          list.push(line.slice(b[0].length).replace(/\*\*|__/g, '').trim());
          continue;
        }
        if (list.length && /^\s{2,}\S/.test(line)) {
          list[list.length - 1] += ' ' + line.trim();
          continue;
        }
        flushList();
        // a short heading-like first line followed by text becomes its own block
        if (buf.length === 0 && lines.length > 1 && line.trim().length < 90 && !/[.,;:]$/.test(line.trim()) && line === lines[0]) {
          blocks.push({ kind: 'para', text: line.trim(), page: pg });
          continue;
        }
        buf.push(line);
      }
      flushBuf();
      flushList();
    }
    page++;
  }
  return {
    meta, blocks, pageCount: hasPages ? page - 1 : null, pagesWithText: hasPages ? page - 1 : 0, pageSource: hasPages ? 'manual-breaks' : 'none', ocrPages: 0,
    warnings: hasPages ? [] : ['Plain-text file has no page markers; locations are given by chapter/section.'],
  };
}

// ─────────────────────────── RTF ───────────────────────────
const SKIP_DEST = new Set([
  'fonttbl', 'colortbl', 'stylesheet', 'pict', 'object', 'themedata', 'colorschememapping', 'datastore', 'latentstyles', 'xmlnstbl', 'listtable',
  'listoverridetable', 'rsidtbl', 'generator', 'header', 'footer', 'headerl', 'headerr', 'footerl', 'footerr', 'fldinst', 'filetbl', 'revtbl',
  'operator', 'company', 'comment', 'doccomm', 'keywords', 'subject', 'category', 'nonshppict', 'shp', 'mmathPr', 'pgdsctbl', 'wgrffmtfilter', 'xe', 'tc',
]);
const RTF_1252: Record<number, string> = { 0x91: '‘', 0x92: '’', 0x93: '“', 0x94: '”', 0x95: '•', 0x96: '–', 0x97: '—', 0x85: '…' };

export function extractRtf(src: string): ExtractResult {
  const meta: ExtractResult['meta'] = {};
  type St = { skip: boolean; dest: string; uc: number };
  const stack: St[] = [];
  let st: St = { skip: false, dest: '', uc: 1 };
  let out = '';
  let capture = '';
  let skipChars = 0;
  let pendingOutline: number | null = null;
  const paraMarks: { at: number; outline: number | null }[] = [];
  const emit = (s: string) => {
    if (st.skip) return;
    if (st.dest === 'title' || st.dest === 'author') capture += s;
    else out += s;
  };
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (ch === '{') {
      stack.push(st);
      st = { ...st };
      i++;
      if (src.startsWith('\\*', i)) {
        st.skip = true;
        i += 2;
      }
      continue;
    }
    if (ch === '}') {
      if ((st.dest === 'title' || st.dest === 'author') && capture.trim()) {
        if (st.dest === 'title') meta.title = capture.trim();
        else meta.author = capture.trim();
      }
      if (st.dest === 'title' || st.dest === 'author') capture = '';
      st = stack.pop() || { skip: false, dest: '', uc: 1 };
      i++;
      continue;
    }
    if (ch === '\\') {
      const next = src[i + 1];
      if (next === '\\' || next === '{' || next === '}') {
        emit(next);
        i += 2;
        continue;
      }
      if (next === "'") {
        const code = parseInt(src.substr(i + 2, 2), 16);
        if (skipChars > 0) skipChars--;
        else emit(RTF_1252[code] ?? String.fromCharCode(code));
        i += 4;
        continue;
      }
      if (next === '~') { emit(' '); i += 2; continue; }
      if (next === '-' || next === '_') { i += 2; continue; }
      if (next === '\n' || next === '\r') { emit('\n'); i += 2; continue; }
      const m = /^\\([a-zA-Z]+)(-?\d+)? ?/.exec(src.slice(i, i + 40));
      if (!m) { i++; continue; }
      const word = m[1];
      const param = m[2] !== undefined ? Number(m[2]) : null;
      i += m[0].length;
      if (SKIP_DEST.has(word)) { st.skip = true; continue; }
      switch (word) {
        case 'info': st.dest = 'info'; break;
        case 'title': st.dest = 'title'; break;
        case 'author': st.dest = 'author'; break;
        case 'yr': if (stack.some((s) => s.dest === 'info') && param && !meta.year) meta.year = String(param); break;
        case 'par': case 'sect': emit('\n'); if (!st.skip && st.dest !== 'info') { paraMarks.push({ at: out.length, outline: pendingOutline }); } break;
        case 'pard': pendingOutline = null; break;
        case 'outlinelevel': pendingOutline = param; break;
        case 'line': emit(' '); break;
        case 'tab': emit(' '); break;
        case 'page': emit('\f'); break;
        case 'cell': emit(' | '); break;
        case 'row': emit('\n'); break;
        case 'bullet': emit('• '); break;
        case 'emdash': emit('—'); break;
        case 'endash': emit('–'); break;
        case 'lquote': emit('‘'); break;
        case 'rquote': emit('’'); break;
        case 'ldblquote': emit('“'); break;
        case 'rdblquote': emit('”'); break;
        case 'uc': st.uc = param ?? 1; break;
        case 'u': {
          const code = param! < 0 ? param! + 65536 : param!;
          emit(String.fromCharCode(code));
          skipChars = st.uc;
          break;
        }
        default: break;
      }
      continue;
    }
    if (ch === '\r' || ch === '\n') { i++; continue; }
    if (skipChars > 0) { skipChars--; i++; continue; }
    if (st.dest === 'info' && !st.skip) { i++; continue; }
    emit(ch);
    i++;
  }
  // map outline levels onto paragraphs → markdown-style headings, then reuse the plain parser
  let text = '';
  let last = 0;
  for (const pm of paraMarks) {
    const para = out.slice(last, pm.at);
    if (pm.outline !== null && pm.outline < 6 && para.trim() && para.trim().length < 200) text += '\n\n' + '#'.repeat(pm.outline + 1) + ' ' + para.trim() + '\n\n';
    else text += para;
    last = pm.at;
  }
  text += out.slice(last);
  const res = extractPlain(text.replace(/\n(?!\n)/g, '\n\n'), true);
  res.meta = { ...meta, ...(res.meta.title && !meta.title ? { title: res.meta.title } : {}) };
  return res;
}

// ─────────────────────────── HTML ───────────────────────────
export function extractHtml(src: string): ExtractResult {
  const d = new DOMParser().parseFromString(src, 'text/html');
  const blocks: Block[] = [];
  const meta: ExtractResult['meta'] = { title: d.title || undefined };
  const author = d.querySelector('meta[name="author"]')?.getAttribute('content');
  if (author) meta.author = author;
  d.querySelectorAll('script,style,nav,footer,header').forEach((e) => e.remove());
  d.body?.querySelectorAll('h1,h2,h3,h4,p,ul,ol,table,blockquote,dl').forEach((el) => {
    const tag = el.tagName.toLowerCase();
    if (el.closest('table') && tag !== 'table') return;
    if (tag !== 'ul' && tag !== 'ol' && el.closest('li')) return;
    const text = (el.textContent || '').replace(/\s+/g, ' ').trim();
    if (!text) return;
    if (/^h\d$/.test(tag)) blocks.push({ kind: 'heading', text, level: Number(tag[1]), page: null, source: 'style' });
    else if (tag === 'ul' || tag === 'ol') {
      const items = Array.from(el.querySelectorAll(':scope > li')).map((li) => (li.textContent || '').replace(/\s+/g, ' ').trim()).filter(Boolean);
      if (items.length) blocks.push({ kind: 'list', text: items.join('\n'), items, page: null, ordered: tag === 'ol' });
    } else if (tag === 'table') {
      const rows = Array.from(el.querySelectorAll('tr')).map((tr) => Array.from(tr.children).map((c) => (c.textContent || '').trim()));
      blocks.push({ kind: 'table', text: rows.map((r) => r.join(' | ')).join('\n'), rows, page: null });
    } else if (tag === 'dl') {
      const dts = Array.from(el.querySelectorAll('dt'));
      for (const dt of dts) {
        const dd = dt.nextElementSibling;
        if (dd && dd.tagName.toLowerCase() === 'dd') blocks.push({ kind: 'para', text: `${dt.textContent?.trim()}: ${dd.textContent?.trim()}`, page: null });
      }
    } else {
      const emphasis = Array.from(el.querySelectorAll('strong,b,em,dfn')).map((e) => (e.textContent || '').trim()).filter((x) => x.length > 1 && x.length < 80);
      blocks.push({ kind: 'para', text, page: null, emphasis });
    }
  });
  return { meta, blocks, pageCount: null, pagesWithText: 0, pageSource: 'none', ocrPages: 0, warnings: ['Web page: no page numbers available.'] };
}
