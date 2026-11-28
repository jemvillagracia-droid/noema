import JSZip from 'jszip';
import * as XLSX from 'xlsx';
import type { Block, ExtractResult } from './blocks';

// ─────────────────────────── shared XML helpers ───────────────────────────
function parseXml(s: string): Document {
  return new DOMParser().parseFromString(s, 'application/xml');
}
function els(root: Document | Element, tag: string): Element[] {
  return Array.from(root.getElementsByTagName(tag));
}
function first(root: Document | Element, tag: string): Element | undefined {
  return root.getElementsByTagName(tag)[0];
}
function attr(e: Element | undefined, name: string): string | null {
  return e ? e.getAttribute(name) : null;
}
function childElements(e: Element): Element[] {
  const out: Element[] = [];
  for (let n = e.firstChild; n; n = n.nextSibling) if (n.nodeType === 1) out.push(n as Element);
  return out;
}

async function coreMeta(zip: JSZip): Promise<ExtractResult['meta']> {
  const meta: ExtractResult['meta'] = {};
  const core = await zip.file('docProps/core.xml')?.async('string');
  if (core) {
    const d = parseXml(core);
    const t = first(d, 'dc:title')?.textContent?.trim();
    const a = first(d, 'dc:creator')?.textContent?.trim();
    const c = first(d, 'dcterms:created')?.textContent?.trim();
    if (t) meta.title = t;
    if (a) meta.author = a;
    if (c && /^\d{4}/.test(c)) meta.year = c.slice(0, 4);
  }
  const app = await zip.file('docProps/app.xml')?.async('string');
  if (app) {
    const company = first(parseXml(app), 'Company')?.textContent?.trim();
    if (company) meta.publisher = company;
  }
  return meta;
}

// ─────────────────────────── DOCX ───────────────────────────
export async function extractDocx(data: ArrayBuffer): Promise<ExtractResult> {
  const zip = await JSZip.loadAsync(data);
  const xml = await zip.file('word/document.xml')?.async('string');
  if (!xml) throw new Error('word/document.xml missing — not a valid DOCX file.');
  const meta = await coreMeta(zip);
  const warnings: string[] = [];

  const styleInfo = new Map<string, { name: string; outline: number | null }>();
  const stylesXml = await zip.file('word/styles.xml')?.async('string');
  if (stylesXml) {
    for (const st of els(parseXml(stylesXml), 'w:style')) {
      const id = attr(st, 'w:styleId');
      if (!id) continue;
      const name = attr(first(st, 'w:name'), 'w:val') || id;
      const ol = attr(first(st, 'w:outlineLvl'), 'w:val');
      styleInfo.set(id, { name, outline: ol !== null ? Number(ol) : null });
    }
  }

  const rendered = (xml.match(/<w:lastRenderedPageBreak\s*\/>/g) || []).length;
  const manual = (xml.match(/<w:br [^>]*w:type="page"/g) || []).length + (xml.match(/<w:pageBreakBefore(?![^>]*w:val="(?:0|false)")[^>]*\/>/g) || []).length;
  const pageSource: ExtractResult['pageSource'] = rendered > 0 ? 'rendered-breaks' : manual > 0 ? 'manual-breaks' : 'none';
  let page = 1;

  const doc = parseXml(xml);
  const body = first(doc, 'w:body');
  if (!body) throw new Error('DOCX body not found.');
  const blocks: Block[] = [];
  let list: Block | null = null;
  let tables = 0;

  const paraText = (p: Element, track: boolean): { text: string; bold: string[] } => {
    let text = '';
    const bold: string[] = [];
    let boldRun = '';
    const walk = (n: Element) => {
      for (const ch of childElements(n)) {
        const tag = ch.tagName;
        if (tag === 'w:r') {
          const rPr = first(ch, 'w:rPr');
          const b = rPr ? first(rPr, 'w:b') : undefined;
          const isBold = !!b && !['0', 'false'].includes(attr(b, 'w:val') || '');
          let runText = '';
          for (const rc of childElements(ch)) {
            if (rc.tagName === 'w:t') runText += rc.textContent || '';
            else if (rc.tagName === 'w:tab') runText += ' ';
            else if (rc.tagName === 'w:br') {
              if (attr(rc, 'w:type') === 'page') {
                if (track && pageSource === 'manual-breaks') page++;
              } else runText += ' ';
            } else if (rc.tagName === 'w:lastRenderedPageBreak') {
              if (track && pageSource === 'rendered-breaks' && (text.trim() || blocks.length)) page++;
            }
          }
          text += runText;
          if (isBold && runText.trim()) boldRun += runText;
          else if (boldRun.trim()) {
            bold.push(boldRun.trim());
            boldRun = '';
          }
        } else if (tag === 'w:hyperlink' || tag === 'w:smartTag' || tag === 'w:ins' || tag === 'w:sdt' || tag === 'w:sdtContent' || tag === 'w:fldSimple') {
          walk(ch);
        }
      }
    };
    walk(p);
    if (boldRun.trim()) bold.push(boldRun.trim());
    return { text: text.replace(/\s+/g, ' ').trim(), bold: bold.filter((b) => b.length > 1 && b.length < 80) };
  };

  const flushList = () => {
    if (list && list.items!.length) blocks.push(list);
    list = null;
  };

  const handleParagraph = (p: Element) => {
    const pPr = first(p, 'w:pPr');
    const styleId = attr(pPr ? first(pPr, 'w:pStyle') : undefined, 'w:val') || '';
    const st = styleInfo.get(styleId);
    const styleName = (st?.name || styleId).toLowerCase();
    const directOutline = attr(pPr ? first(pPr, 'w:outlineLvl') : undefined, 'w:val');
    const pbb = pPr ? first(pPr, 'w:pageBreakBefore') : undefined;
    if (pbb && !['0', 'false'].includes(attr(pbb, 'w:val') || '') && pageSource === 'manual-breaks' && blocks.length) page++;
    const startPage = page;
    const { text, bold } = paraText(p, true);
    const pg = pageSource === 'none' ? null : startPage;
    if (!text) return;
    let level: number | null = null;
    const hm = styleName.match(/^heading\s*(\d)/);
    if (hm) level = Number(hm[1]);
    else if (directOutline !== null && Number(directOutline) < 6) level = Number(directOutline) + 1;
    else if (st?.outline !== null && st?.outline !== undefined && st.outline < 6) level = st.outline + 1;
    if (styleName === 'title') {
      if (!meta.title) meta.title = text;
      flushList();
      return;
    }
    if (styleName === 'subtitle') return;
    if (level === null && bold.length && bold.join(' ').replace(/\s+/g, ' ').trim() === text && text.split(/\s+/).length <= 12 && !/[.;,]$/.test(text)) {
      level = /^(chapter|unit|part|module|lesson)\s+\S+/i.test(text) ? 1 : 2; // fully bold short line used as a heading
    }
    if (level !== null && text.length < 200) {
      flushList();
      blocks.push({ kind: 'heading', text, level, page: pg, source: 'style' });
      return;
    }
    const isList = !!(pPr && first(pPr, 'w:numPr')) || /list/.test(styleName);
    if (isList) {
      if (!list) list = { kind: 'list', text: '', items: [], page: pg, emphasis: [] };
      list.items!.push(text);
      list.text = list.items!.join('\n');
      list.emphasis!.push(...bold);
      return;
    }
    flushList();
    if (/caption/.test(styleName)) blocks.push({ kind: 'caption', text, page: pg });
    else blocks.push({ kind: 'para', text, page: pg, emphasis: bold });
  };

  for (const node of childElements(body)) {
    if (node.tagName === 'w:p') handleParagraph(node);
    else if (node.tagName === 'w:tbl') {
      flushList();
      const rows: string[][] = [];
      for (const tr of childElements(node).filter((e) => e.tagName === 'w:tr')) {
        const cells = childElements(tr)
          .filter((e) => e.tagName === 'w:tc')
          .map((tc) => els(tc, 'w:p').map((p) => paraText(p, false).text).join(' ').trim());
        if (cells.some(Boolean)) rows.push(cells);
      }
      if (rows.length) {
        tables++;
        blocks.push({ kind: 'table', text: rows.map((r) => r.join(' | ')).join('\n'), rows, page: pageSource === 'none' ? null : page });
      }
    } else if (node.tagName === 'w:sdt') {
      for (const p of els(node, 'w:p')) handleParagraph(p);
    }
  }
  flushList();
  if (pageSource === 'none') warnings.push('This Word file carries no page-break markers, so page numbers are unavailable (locations are given by chapter/section).');
  else if (pageSource === 'manual-breaks') warnings.push('Page numbers are derived from manual page breaks and may differ from the printed layout.');
  return { meta, blocks, pageCount: pageSource === 'none' ? null : page, pagesWithText: pageSource === 'none' ? 0 : page, pageSource, ocrPages: 0, warnings };
}

// ─────────────────────────── PPTX ───────────────────────────
export async function extractPptx(data: ArrayBuffer): Promise<ExtractResult> {
  const zip = await JSZip.loadAsync(data);
  const meta = await coreMeta(zip);
  const pres = await zip.file('ppt/presentation.xml')?.async('string');
  const relsXml = await zip.file('ppt/_rels/presentation.xml.rels')?.async('string');
  if (!pres || !relsXml) throw new Error('Not a valid PPTX file.');
  const rels = new Map(els(parseXml(relsXml), 'Relationship').map((r) => [attr(r, 'Id')!, attr(r, 'Target')!]));
  const presDoc = parseXml(pres);
  const sldIds = els(presDoc, 'p:sldId').map((e) => ({ id: attr(e, 'id')!, rid: attr(e, 'r:id')! }));
  const sectionByslide = new Map<string, string>();
  for (const sec of els(presDoc, 'p14:section')) {
    const name = attr(sec, 'name') || 'Section';
    for (const s of els(sec, 'p14:sldId')) sectionByslide.set(attr(s, 'id')!, name);
  }
  const blocks: Block[] = [];
  const sections: { title: string; firstPage: number }[] = [];
  let lastSection = '';
  const resolve = (base: string, target: string) => {
    if (target.startsWith('/')) return target.slice(1);
    const parts = base.split('/').slice(0, -1);
    for (const seg of target.split('/')) {
      if (seg === '..') parts.pop();
      else if (seg !== '.') parts.push(seg);
    }
    return parts.join('/');
  };
  const textOfShape = (sp: Element) =>
    els(sp, 'a:p')
      .map((p) => ({ lvl: Number(attr(first(p, 'a:pPr'), 'lvl') || 0), text: els(p, 'a:t').map((t) => t.textContent || '').join('').replace(/\s+/g, ' ').trim() }))
      .filter((x) => x.text);

  let n = 0;
  for (const s of sldIds) {
    n++;
    const path = resolve('ppt/presentation.xml', rels.get(s.rid) || '');
    const xml = await zip.file(path)?.async('string');
    if (!xml) continue;
    const sec = sectionByslide.get(s.id);
    if (sec && sec !== lastSection) {
      sections.push({ title: sec, firstPage: n });
      lastSection = sec;
    }
    const d = parseXml(xml);
    // layout type
    let layoutType = '';
    const srelsPath = path.replace(/slides\/(slide\d+\.xml)$/, 'slides/_rels/$1.rels');
    const srels = await zip.file(srelsPath)?.async('string');
    let notesPath = '';
    if (srels) {
      for (const r of els(parseXml(srels), 'Relationship')) {
        const type = attr(r, 'Type') || '';
        const target = resolve(path, attr(r, 'Target') || '');
        if (type.endsWith('/slideLayout')) {
          const lx = await zip.file(target)?.async('string');
          if (lx) layoutType = attr(first(parseXml(lx), 'p:sldLayout'), 'type') || '';
        } else if (type.endsWith('/notesSlide')) notesPath = target;
      }
    }
    let title = '';
    const bodyParas: { lvl: number; text: string }[] = [];
    for (const sp of els(d, 'p:sp')) {
      const ph = first(sp, 'p:ph');
      const phType = attr(ph, 'type') || '';
      const paras = textOfShape(sp);
      if (!paras.length) continue;
      if ((phType === 'title' || phType === 'ctrTitle') && !title) title = paras.map((p) => p.text).join(' ');
      else if (phType === 'sldNum' || phType === 'dt' || phType === 'ftr') continue;
      else bodyParas.push(...paras);
    }
    if (n === 1 && (layoutType === 'title' || /ctrTitle/.test(xml)) && title && !meta.title) meta.title = title;
    if (title) blocks.push({ kind: 'heading', text: title, level: layoutType === 'secHead' ? 1 : 2, page: n, source: 'slide-title' });
    // bullets → list; long lines → paragraphs
    const items = bodyParas.filter((p) => p.text.split(/\s+/).length < 60);
    if (items.length >= 2) blocks.push({ kind: 'list', text: items.map((i) => i.text).join('\n'), items: items.map((i) => i.text), page: n });
    else for (const p of bodyParas) blocks.push({ kind: 'para', text: p.text, page: n });
    for (const p of bodyParas.filter((p) => p.text.split(/\s+/).length >= 60)) if (items.length >= 2) blocks.push({ kind: 'para', text: p.text, page: n });
    for (const tbl of els(d, 'a:tbl')) {
      const rows = els(tbl, 'a:tr').map((tr) => els(tr, 'a:tc').map((tc) => els(tc, 'a:t').map((t) => t.textContent).join(' ').trim()));
      if (rows.length) blocks.push({ kind: 'table', text: rows.map((r) => r.join(' | ')).join('\n'), rows, page: n });
    }
    if (notesPath) {
      const nx = await zip.file(notesPath)?.async('string');
      if (nx) {
        const nd = parseXml(nx);
        for (const sp of els(nd, 'p:sp')) {
          const phType = attr(first(sp, 'p:ph'), 'type') || '';
          if (phType !== 'body') continue;
          const t = textOfShape(sp).map((p) => p.text).join(' ');
          if (t.length > 20) blocks.push({ kind: 'para', text: t, page: n });
        }
      }
    }
  }
  return { meta, blocks, pageCount: n, pagesWithText: n, pageSource: 'slides', ocrPages: 0, sections: sections.length > 1 ? sections : undefined, warnings: [] };
}

// ─────────────────────────── legacy binary (CFB) helpers ───────────────────────────
function cfbRead(data: ArrayBuffer) {
  return XLSX.CFB.read(new Uint8Array(data), { type: 'array' });
}
function cfbStream(cfb: any, name: string): Uint8Array | null {
  const e = XLSX.CFB.find(cfb, name);
  if (!e || !e.content) return null;
  return e.content instanceof Uint8Array ? e.content : new Uint8Array(e.content as ArrayLike<number>);
}
const CP1252: Record<number, string> = {
  0x80: '€', 0x82: '‚', 0x83: 'ƒ', 0x84: '„', 0x85: '…', 0x86: '†', 0x87: '‡', 0x88: 'ˆ', 0x89: '‰', 0x8a: 'Š', 0x8b: '‹', 0x8c: 'Œ', 0x8e: 'Ž',
  0x91: '‘', 0x92: '’', 0x93: '“', 0x94: '”', 0x95: '•', 0x96: '–', 0x97: '—', 0x98: '˜', 0x99: '™', 0x9a: 'š', 0x9b: '›', 0x9c: 'œ', 0x9e: 'ž', 0x9f: 'Ÿ',
};
function decode1252(bytes: Uint8Array, start: number, len: number): string {
  let s = '';
  for (let i = start; i < start + len && i < bytes.length; i++) {
    const b = bytes[i];
    s += CP1252[b] ?? String.fromCharCode(b);
  }
  return s;
}
function decodeUtf16(bytes: Uint8Array, start: number, chars: number): string {
  let s = '';
  for (let i = 0; i < chars; i++) {
    const o = start + i * 2;
    if (o + 1 >= bytes.length) break;
    s += String.fromCharCode(bytes[o] | (bytes[o + 1] << 8));
  }
  return s;
}
const u16 = (b: Uint8Array, o: number) => b[o] | (b[o + 1] << 8);
const u32 = (b: Uint8Array, o: number) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;

/** OLE SummaryInformation: title (2), author (4), created (12). */
function summaryInfo(cfb: any): ExtractResult['meta'] {
  const meta: ExtractResult['meta'] = {};
  const s = cfbStream(cfb, '\u0005SummaryInformation');
  if (!s || s.length < 48) return meta;
  try {
    const setOffset = u32(s, 44);
    const count = u32(s, setOffset + 4);
    for (let i = 0; i < count; i++) {
      const pid = u32(s, setOffset + 8 + i * 8);
      const off = setOffset + u32(s, setOffset + 12 + i * 8);
      const type = u32(s, off);
      if ((pid === 2 || pid === 4) && type === 30) {
        const len = u32(s, off + 4);
        const str = decode1252(s, off + 8, len).replace(/\0+$/, '').trim();
        if (str) pid === 2 ? (meta.title = str) : (meta.author = str);
      } else if (pid === 12 && type === 64) {
        const lo = u32(s, off + 4), hi = u32(s, off + 8);
        const ms = (hi * 4294967296 + lo) / 10000 - 11644473600000;
        const y = new Date(ms).getUTCFullYear();
        if (y > 1980 && y < 2100) meta.year = String(y);
      }
    }
  } catch {
    /* ignore */
  }
  return meta;
}

// ─────────────────────────── DOC (Word 97-2003) ───────────────────────────
export async function extractDoc(data: ArrayBuffer): Promise<ExtractResult> {
  const cfb = cfbRead(data);
  const meta = summaryInfo(cfb);
  const wd = cfbStream(cfb, 'WordDocument');
  if (!wd) throw new Error('WordDocument stream not found — not a Word 97-2003 file.');
  const flags = u16(wd, 0x0a);
  const tableName = flags & 0x0200 ? '1Table' : '0Table';
  const table = cfbStream(cfb, tableName);
  const ccpText = u32(wd, 0x4c);
  let raw = '';
  if (table) {
    const fcClx = u32(wd, 0x1a2);
    const lcbClx = u32(wd, 0x1a6);
    let pos = fcClx;
    const end = fcClx + lcbClx;
    while (pos < end && table[pos] === 0x01) pos += 3 + u16(table, pos + 1); // skip Prc
    if (table[pos] === 0x02) {
      const lcb = u32(table, pos + 1);
      const plc = pos + 5;
      const n = (lcb - 4) / 12;
      const cps: number[] = [];
      for (let i = 0; i <= n; i++) cps.push(u32(table, plc + i * 4));
      for (let i = 0; i < n; i++) {
        const pcd = plc + (n + 1) * 4 + i * 8;
        const fcRaw = u32(table, pcd + 2);
        const compressed = (fcRaw & 0x40000000) !== 0;
        const fc = fcRaw & 0x3fffffff;
        const count = Math.min(cps[i + 1], ccpText) - cps[i];
        if (count <= 0) continue;
        raw += compressed ? decode1252(wd, fc / 2, count) : decodeUtf16(wd, fc, count);
        if (cps[i + 1] >= ccpText) break;
      }
    }
  }
  if (!raw) {
    // fallback: printable runs
    raw = decode1252(wd, 0x600, wd.length - 0x600).replace(/[^\x20-\x7e\r\n -ÿ]+/g, '\n');
  }
  // strip field codes: \x13 code \x14 result \x15 → result
  raw = raw.replace(/\x13[^\x13\x14\x15]*\x14([^\x13\x15]*)\x15/g, '$1').replace(/\x13[^\x15]*\x15/g, '');
  const hasBreaks = raw.includes('\x0c');
  let page = 1;
  const blocks: Block[] = [];
  for (const chunk of raw.split(/(\x0c)/)) {
    if (chunk === '\x0c') {
      page++;
      continue;
    }
    for (const line of chunk.split(/[\r\x07]/)) {
      const t = line.replace(/[\x00-\x08\x0b\x0e-\x1f]/g, ' ').replace(/\s+/g, ' ').trim();
      if (t) blocks.push({ kind: 'para', text: t, page: hasBreaks ? page : null });
    }
  }
  return {
    meta, blocks, pageCount: hasBreaks ? page : null, pagesWithText: hasBreaks ? page : 0, pageSource: hasBreaks ? 'manual-breaks' : 'none', ocrPages: 0,
    warnings: ['Legacy .doc file: heading styles are inferred from text patterns. Save as .docx for the most accurate chapter detection.'],
  };
}

// ─────────────────────────── PPT (PowerPoint 97-2003) ───────────────────────────
export async function extractPpt(data: ArrayBuffer): Promise<ExtractResult> {
  const cfb = cfbRead(data);
  const meta = summaryInfo(cfb);
  const s = cfbStream(cfb, 'PowerPoint Document');
  if (!s) throw new Error('PowerPoint Document stream not found.');
  const blocks: Block[] = [];
  let slide = 0;
  let textType = -1;
  const walk = (start: number, end: number, depth: number) => {
    let p = start;
    while (p + 8 <= end) {
      const verInst = u16(s, p);
      const type = u16(s, p + 2);
      const len = u32(s, p + 4);
      const body = p + 8;
      if (body + len > end + 8 && depth > 0) break;
      if ((verInst & 0x0f) === 0x0f) {
        walk(body, Math.min(body + len, s.length), depth + 1);
      } else if (type === 0x03f3) {
        slide++; // SlidePersistAtom inside SlideListWithText
      } else if (type === 0x0f9f) {
        textType = u32(s, body);
      } else if (type === 0x0fa0 || type === 0x0fa8) {
        const text = (type === 0x0fa0 ? decodeUtf16(s, body, len / 2) : decode1252(s, body, len)).replace(/[\r\v]+/g, '\n').trim();
        if (text) {
          const pg = slide || null;
          if (textType === 0 || textType === 6) blocks.push({ kind: 'heading', text: text.replace(/\n/g, ' '), level: 2, page: pg, source: 'slide-title' });
          else {
            const items = text.split('\n').map((x) => x.trim()).filter(Boolean);
            if (items.length > 1) blocks.push({ kind: 'list', text: items.join('\n'), items, page: pg });
            else blocks.push({ kind: 'para', text: items[0], page: pg });
          }
        }
      }
      p = body + len;
    }
  };
  walk(0, s.length, 0);
  return {
    meta, blocks, pageCount: slide || null, pagesWithText: slide, pageSource: slide ? 'slides' : 'none', ocrPages: 0,
    warnings: ['Legacy .ppt file: text was recovered from slide text records. Save as .pptx for best fidelity.'],
  };
}
