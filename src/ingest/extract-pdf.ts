import * as pdfjs from 'pdfjs-dist';
// Bundle the pdf.js worker inline so the app works offline and as a single file.
import PdfWorker from 'pdfjs-dist/build/pdf.worker.min.mjs?worker&inline';
import type { Block, ExtractResult, OutlineEntry, ProgressFn } from './blocks';
import { ocrCanvas } from './ocr';

let workerReady = false;
async function ensureWorker() {
  if (workerReady) return;
  if (typeof location !== 'undefined' && location.protocol === 'file:') {
    // Opened from disk: browsers block module workers here, so run the parser on the main thread.
    await import('pdfjs-dist/build/pdf.worker.min.mjs');
  } else {
    pdfjs.GlobalWorkerOptions.workerPort = new PdfWorker();
  }
  workerReady = true;
}

interface Line {
  text: string;
  y: number;
  x: number;
  xEnd: number;
  size: number;
  page: number;
  pw?: number;
  ph?: number;
}

const BULLET_RE = /^\s*([•●▪■◦○·‣⁃∙•]|[-–*]\s|\(?[a-z]\)|\(?\d{1,2}[.)])\s*/;

export async function extractPdf(data: ArrayBuffer, opts: { ocr: boolean; ocrLang: string }, progress: ProgressFn): Promise<ExtractResult> {
  await ensureWorker();
  const warnings: string[] = [];
  const pdf = await pdfjs.getDocument({ data: new Uint8Array(data), isEvalSupported: false, useSystemFonts: true }).promise;
  const meta: ExtractResult['meta'] = {};
  try {
    const md = await pdf.getMetadata();
    const info = (md.info || {}) as Record<string, string>;
    if (info.Title && info.Title.trim().length > 2) meta.title = info.Title.trim();
    if (info.Author) meta.author = info.Author.trim();
    const date = info.CreationDate || info.ModDate;
    const ym = date?.match(/D:(\d{4})/);
    if (ym) meta.year = ym[1];
    if (info.Producer && /press|publish/i.test(info.Producer)) meta.publisher = info.Producer;
  } catch {
    /* metadata optional */
  }

  let pageLabels: string[] | undefined;
  try {
    const labels = await pdf.getPageLabels();
    if (labels && labels.some((l, i) => l && l !== String(i + 1))) pageLabels = labels.map((l, i) => l || String(i + 1));
  } catch {
    /* optional */
  }

  // outline (bookmarks) → authoritative table of contents when present
  let outline: OutlineEntry[] | undefined;
  try {
    const ol = await pdf.getOutline();
    if (ol && ol.length) {
      outline = [];
      const walk = async (nodes: any[], level: number) => {
        for (const n of nodes) {
          let page: number | null = null;
          try {
            const dest = typeof n.dest === 'string' ? await pdf.getDestination(n.dest) : n.dest;
            if (dest && dest[0]) page = (await pdf.getPageIndex(dest[0])) + 1;
          } catch {
            page = null;
          }
          outline!.push({ title: String(n.title || '').trim(), page, level });
          if (n.items?.length && level < 3) await walk(n.items, level + 1);
        }
      };
      await walk(ol, 1);
      outline = outline.filter((o) => o.title);
      if (outline.length < 2) outline = undefined;
    }
  } catch {
    outline = undefined;
  }

  const numPages = pdf.numPages;
  const lines: Line[] = [];
  let ocrPages = 0;
  let ocrBroken = false;
  let pagesWithText = 0;
  const ocrBlocks: Block[] = [];
  for (let p = 1; p <= pdf.numPages; p++) {
    progress((p - 1) / pdf.numPages, 'SYNCHRONIZING KNOWLEDGE ARCHIVE', `Reading page ${p} of ${pdf.numPages}`);
    const page = await pdf.getPage(p);
    const tc = await page.getTextContent();
    const items = (tc.items as any[]).filter((it) => typeof it.str === 'string' && it.str.trim() !== '');
    const chars = items.reduce((a, it) => a + it.str.length, 0);
    if (chars < 30) {
      if (opts.ocr && !ocrBroken && typeof document !== 'undefined') {
        progress((p - 1) / pdf.numPages, 'OPTICAL RECOGNITION ENGAGED', `Page ${p} has no text layer — running OCR`);
        try {
          const viewport = page.getViewport({ scale: 2 });
          const canvas = document.createElement('canvas');
          canvas.width = viewport.width;
          canvas.height = viewport.height;
          await page.render({ canvasContext: canvas.getContext('2d')!, viewport }).promise;
          const text = await ocrCanvas(canvas, opts.ocrLang);
          if (text.trim().length > 20) {
            ocrPages++;
            pagesWithText++;
            for (const para of text.split(/\n\s*\n/)) {
              const t = para.replace(/-\n(?=[a-z])/g, '').replace(/\n/g, ' ').trim();
              if (t) ocrBlocks.push({ kind: 'para', text: t, page: p, source: 'heuristic' });
            }
          }
        } catch (e) {
          ocrBroken = true; // don't keep retrying a failing engine on every page
          warnings.push(`Scanned pages could not be read (${(e as Error).message}). Pages ${p} onward without a text layer were skipped.`);
        }
      } else if (chars === 0) {
        warnings.push(`Page ${p} has no extractable text${opts.ocr ? '' : ' (OCR disabled in settings)'}.`);
      }
      if (chars === 0) continue;
    } else pagesWithText++;

    // ── reconstruct lines, column-aware ──
    const vp = page.getViewport({ scale: 1 });
    const PW = vp.width, PH = vp.height;
    const its = items
      .map((it) => {
        const t = it.transform as number[];
        const size = Math.hypot(t[2], t[3]) || it.height || 10;
        return { str: (it.str as string).normalize('NFKC').replace(/\u00ad/g, ''), x: t[4], y: t[5], w: Math.max(0, it.width as number), size };
      })
      .filter((it) => it.str.trim() || it.str === ' ')
      .sort((a, b) => b.y - a.y || a.x - b.x);
    type It = (typeof its)[number];
    const rows: It[][] = [];
    for (const it of its) {
      const r = rows[rows.length - 1];
      if (r && Math.abs(it.y - r[0].y) <= Math.max(2, it.size * 0.45)) r.push(it);
      else rows.push([it]);
    }
    const frags: Line[] = [];
    for (const r of rows) {
      r.sort((a, b) => a.x - b.x);
      // split a visual row into fragments at wide gaps (column gutters, tab stops)
      let cur: It[] = [];
      const flush = () => {
        const parts = cur.filter((c) => c.str.trim());
        if (!parts.length) return (cur = []);
        const gaps: number[] = [];
        for (let i = 1; i < parts.length; i++) gaps.push(parts[i].x - (parts[i - 1].x + parts[i - 1].w));
        // letter-spaced text (one glyph per item): only a clearly larger gap is a word space
        const singles = parts.filter((c) => c.str.trim().length === 1).length / parts.length;
        const med = gaps.length ? gaps.slice().sort((a, b) => a - b)[Math.floor(gaps.length / 2)] : 0;
        const size = parts.map((c) => c.size).sort((a, b) => a - b)[Math.floor(parts.length / 2)];
        const thr = singles > 0.6 ? Math.max(med * 1.8, size * 0.12) : size * 0.2;
        let text = parts[0].str;
        for (let i = 1; i < parts.length; i++) {
          if (gaps[i - 1] > thr && !/\s$/.test(text) && !/^\s/.test(parts[i].str)) text += ' ';
          text += parts[i].str;
        }
        const last = parts[parts.length - 1];
        frags.push({ text: text.replace(/\s+/g, ' ').trim(), y: parts[0].y, x: parts[0].x, xEnd: last.x + last.w, size, page: p, pw: PW, ph: PH });
        cur = [];
      };
      for (const it of r) {
        const prev = cur[cur.length - 1];
        if (prev && it.x - (prev.x + prev.w) > Math.max(it.size * 1.8, 14)) flush();
        cur.push(it);
      }
      flush();
    }
    // two-column detection
    const mid = PW / 2;
    const isL = (f: Line) => f.xEnd <= mid + PW * 0.02;
    const isR = (f: Line) => f.x >= mid - PW * 0.02;
    const nL = frags.filter((f) => isL(f) && f.text.length > 20).length;
    const nR = frags.filter((f) => isR(f) && f.text.length > 20).length;
    if (nL >= 4 && nR >= 4) {
      const colTop = Math.max(...frags.filter((f) => (isL(f) || isR(f)) && f.text.length > 20).map((f) => f.y));
      const spanAbove = frags.filter((f) => !isL(f) && !isR(f) && f.y > colTop);
      const spanBelow = frags.filter((f) => !isL(f) && !isR(f) && f.y <= colTop);
      const L = frags.filter((f) => isL(f) && !spanAbove.includes(f));
      const R = frags.filter((f) => isR(f) && !isL(f));
      const byY = (a: Line, b: Line) => b.y - a.y || a.x - b.x;
      lines.push(...spanAbove.sort(byY), ...L.sort(byY), ...R.sort(byY), ...spanBelow.sort(byY));
    } else lines.push(...frags);
    page.cleanup();
  }
  await pdf.destroy();

  // ── body font size (needed to recognise small running heads) ──
  const sizeChars0 = new Map<number, number>();
  for (const l of lines) sizeChars0.set(Math.round(l.size * 2) / 2, (sizeChars0.get(Math.round(l.size * 2) / 2) || 0) + l.text.length);
  const body0 = [...sizeChars0].sort((a, b) => b[1] - a[1])[0]?.[0] || 10;

  // ── remove running headers / footers / page numbers ──
  const byPage = new Map<number, Line[]>();
  for (const l of lines) (byPage.get(l.page) || byPage.set(l.page, []).get(l.page)!).push(l);
  const edgeCounts = new Map<string, number>();
  const edgeKey = (t: string) => t.toLowerCase().replace(/\d+/g, '#').replace(/\s+/g, ' ').trim();
  for (const [, ls] of byPage) {
    const edges = new Set([...ls.slice(0, 2), ...ls.slice(-2)].map((l) => edgeKey(l.text)));
    for (const k of edges) edgeCounts.set(k, (edgeCounts.get(k) || 0) + 1);
  }
  const pagesN = byPage.size;
  const repeated = new Set([...edgeCounts].filter(([k, n]) => n >= Math.max(3, pagesN * 0.35) && k.length < 120).map(([k]) => k));
  const inMargin = (l: Line) => !!l.ph && (l.y > l.ph * 0.935 || l.y < l.ph * 0.06);
  const clean: Line[] = [];
  for (const [, ls] of byPage) {
    ls.forEach((l, i) => {
      const edge = i < 2 || i >= ls.length - 2;
      if (edge && repeated.has(edgeKey(l.text))) return;
      if (inMargin(l) && l.size <= body0 + 0.6 && l.text.length < 140) return; // running head/foot in the page margin
      if (/^(page\s*)?\d{1,4}(\s*(of|\/)\s*\d{1,4})?$/i.test(l.text)) return;
      if (/^[ivxlcdm]{1,6}$/i.test(l.text) && edge) return;
      if (l.text.replace(/[^A-Za-z]/g, '').length < 2) return; // stray symbols
      clean.push(l);
    });
  }

  // ── body font size ──
  const sizeChars = new Map<number, number>();
  for (const l of clean) {
    const k = Math.round(l.size * 2) / 2;
    sizeChars.set(k, (sizeChars.get(k) || 0) + l.text.length);
  }
  const body = [...sizeChars].sort((a, b) => b[1] - a[1])[0]?.[0] || 10;
  const headingSizes = [...new Set(clean.filter((l) => l.size >= body * 1.15 && l.text.length <= 140).map((l) => Math.round(l.size * 2) / 2))].sort(
    (a, b) => b - a,
  );
  // sizes used only on the first two pages once → probably the title page
  const sizeUse = new Map<number, Line[]>();
  for (const l of clean) {
    const k = Math.round(l.size * 2) / 2;
    if (headingSizes.includes(k)) (sizeUse.get(k) || sizeUse.set(k, []).get(k)!).push(l);
  }
  const titleSizes = new Set<number>();
  for (const [k, ls] of sizeUse) if (ls.every((l) => l.page <= 2) && ls.length <= 3 && k === headingSizes[0]) titleSizes.add(k);
  if (!meta.title) {
    const tl = clean.filter((l) => titleSizes.has(Math.round(l.size * 2) / 2));
    if (tl.length) meta.title = tl.map((l) => l.text).join(' ');
  }
  const levelSizes = headingSizes.filter((s) => !titleSizes.has(s)).slice(0, 3);

  // ── assemble blocks ──
  const blocks: Block[] = [];
  let para: Line[] = [];
  let list: { items: string[]; page: number; x: number } | null = null;
  const maxRight = Math.max(...clean.map((l) => l.xEnd), 1);
  const flushPara = () => {
    if (!para.length) return;
    let text = '';
    for (const l of para) {
      if (text.endsWith('-') && /^[a-z]/.test(l.text)) text = text.slice(0, -1) + l.text;
      else text += (text ? ' ' : '') + l.text;
    }
    blocks.push({ kind: 'para', text, page: para[0].page, fontSize: para[0].size, source: 'font' });
    para = [];
  };
  const flushList = () => {
    if (list && list.items.length) blocks.push({ kind: 'list', text: list.items.join('\n'), items: list.items, page: list.page });
    list = null;
  };
  let prev: Line | null = null;
  for (const l of clean) {
    const k = Math.round(l.size * 2) / 2;
    const lvl = levelSizes.indexOf(k);
    const words = l.text.split(/\s+/).length;
    if (titleSizes.has(k)) {
      prev = l;
      continue;
    }
    if (lvl >= 0 && words <= 20) {
      flushPara();
      flushList();
      const last = blocks[blocks.length - 1];
      if (last && last.kind === 'heading' && last.level === lvl + 1 && prev && prev.page === l.page && Math.abs(prev.size - l.size) < 0.6) {
        last.text += ' ' + l.text; // multi-line heading
      } else blocks.push({ kind: 'heading', text: l.text, level: lvl + 1, page: l.page, fontSize: l.size, source: 'font' });
      prev = l;
      continue;
    }
    const bullet = BULLET_RE.exec(l.text);
    if (bullet && l.text.length > bullet[0].length + 1) {
      flushPara();
      if (!list || list.page !== l.page) {
        flushList();
        list = { items: [], page: l.page, x: l.x };
      }
      list.items.push(l.text.slice(bullet[0].length).trim());
      prev = l;
      continue;
    }
    if (list && l.x > list.x + 3 && prev && prev.page === l.page) {
      list.items[list.items.length - 1] += ' ' + l.text; // continuation of a list item
      prev = l;
      continue;
    }
    flushList();
    if (prev && para.length) {
      const gap = prev.y - l.y;
      const lineH = prev.size * 1.25;
      const shortPrev = prev.xEnd < maxRight * 0.82 && /[.:!?"”]$/.test(prev.text);
      if (prev.page !== l.page ? /[.:!?]$/.test(prev.text) : gap > lineH * 1.45 || shortPrev || Math.abs(prev.size - l.size) > 1) flushPara();
    }
    para.push(l);
    prev = l;
  }
  flushPara();
  flushList();
  blocks.push(...ocrBlocks);
  blocks.sort((a, b) => (a.page ?? 0) - (b.page ?? 0));
  if (ocrPages) warnings.push(`${ocrPages} page(s) were read with OCR; recognition errors are possible.`);

  return { meta, blocks, pageCount: numPages, pagesWithText, pageSource: 'pdf', pageLabels, ocrPages, outline, warnings };
}
