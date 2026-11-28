// Turns extracted blocks into a table of contents (chapters → sections → subsections)
// and assigns every block to its location in that tree.
import type { TocNode } from '../types';
import type { Block, ExtractResult } from './blocks';
import { isMostlyUpper, isTitleCase, NUMBER_WORDS, titleCase, wordCount } from '../lib/nlp';
import { romanToInt, uid } from '../lib/util';

export interface StructuredBlock extends Block {
  nodeIds: string[];
  excluded: boolean;
}

const CHAPTER_RE = /^(chapter|unit|part|module|lesson|book|topic)\s+([0-9]{1,3}|[ivxlcdm]{1,7}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\b\s*[.:—–-]?\s*(.*)$/i;
const NUMBERED_RE = /^(\d{1,2})\.(\d{1,2})(?:\.(\d{1,2}))?\.?\s+([A-Z].{1,120})$/;
const TOC_LINE_RE = /(\.{3,}|…{2,}|\s{3,}|\t)\s*\d{1,4}\s*$/;
const EXCLUDE_RE = /^(references|bibliography|works cited|sources|index|subject index|author index|name index|table of contents|contents|brief contents|acknowledg(e)?ments?|about (the )?authors?|copyright|dedication|list of (figures|tables|abbreviations)|credits|(end)?notes|preface|foreword|prologue|to the (student|instructor|reader)|how to use this book|learning (objectives|outcomes|goals)|objectives|chapter (objectives|outline|review|quiz|test|exercises|questions)|review questions|questions for (review|discussion|reflection)|discussion questions|study questions|self[- ]?(test|check|assessment|quiz)|test yourself|check your (understanding|progress)|practice (test|quiz|questions|exercises)|exercises?|activities|activity|assignments?|answers?( key)?|answer key|suggested (readings|activities)|further reading|recommended readings?|web resources|appendix|glossary of symbols)\b/i;

function cleanHeading(s: string) {
  return s.replace(TOC_LINE_RE, '').replace(/\s+/g, ' ').trim();
}

function headingFromText(b: Block, next: Block | undefined): { level: number; title: string } | null {
  const t = b.text.trim();
  if (t.length > 160 || wordCount(t) > 18) return null;
  const cm = CHAPTER_RE.exec(t);
  if (cm) {
    const kind = cm[1].toLowerCase();
    const num = /^\d+$/.test(cm[2]) ? Number(cm[2]) : NUMBER_WORDS[cm[2].toLowerCase()] ?? romanToInt(cm[2]);
    if (num === null || num === undefined || num > 200) return null;
    // "Chapter 3 discusses..." is prose, not a heading
    if (/[.;]$/.test(t) && wordCount(t) > 8) return null;
    if (cm[3] && /^[a-z]/.test(cm[3]) && !/^(and|of|the)\b/.test(cm[3])) return null;
    const lvl = kind === 'part' || kind === 'book' ? 0 : 1;
    return { level: lvl, title: t };
  }
  const nm = NUMBERED_RE.exec(t);
  if (nm && !/[.;:,]$/.test(t) && wordCount(t) <= 14) return { level: nm[3] ? 3 : 2, title: t };
  if (b.kind !== 'para') return null;
  const words = wordCount(t);
  if (isMostlyUpper(t) && words <= 10 && /[A-Z]{3,}/.test(t) && !/[.,;]$/.test(t)) return { level: 2, title: titleCase(t) };
  // Title Case short line followed by a substantial paragraph
  if (words <= 9 && isTitleCase(t) && !/[.,;:?!]$/.test(t) && next && next.kind !== 'heading' && wordCount(next.text) >= 15) return { level: 3, title: t };
  return null;
}

/** Detect and drop printed table-of-contents pages while keeping their entries as hints. */
function dropPrintedToc(blocks: Block[]): Block[] {
  const tocish = (b: Block) => (b.kind === 'list' ? (b.items || []) : b.text.split('\n')).filter((l) => TOC_LINE_RE.test(l.trim())).length;
  const pages = new Map<number | null, { toc: number; total: number }>();
  for (const b of blocks) {
    const e = pages.get(b.page) || { toc: 0, total: 0 };
    e.toc += tocish(b) + (TOC_LINE_RE.test(b.text) ? 1 : 0);
    e.total += 1;
    pages.set(b.page, e);
  }
  return blocks.filter((b) => {
    if (b.page === null) return !(TOC_LINE_RE.test(b.text) && wordCount(b.text) < 16);
    const e = pages.get(b.page)!;
    if (e.toc >= 4 && e.toc / e.total > 0.4) return false; // whole printed contents page
    return true;
  });
}

export function buildStructure(res: ExtractResult, docTitle: string): { toc: TocNode[]; blocks: StructuredBlock[] } {
  let blocks = dropPrintedToc(res.blocks.filter((b) => b.text.trim()));

  // 1) classify headings
  type H = { idx: number; level: number; title: string };
  const heads: H[] = [];
  blocks.forEach((b, i) => {
    if (b.kind === 'heading') {
      const t = cleanHeading(b.text);
      const viaText = headingFromText({ ...b, kind: 'para' }, blocks[i + 1]);
      // explicit chapter wording always wins as level 1
      const lvl = viaText && viaText.level <= 1 ? viaText.level : b.level ?? 2;
      if (t) heads.push({ idx: i, level: lvl, title: t });
    } else if (b.kind === 'para') {
      const h = headingFromText(b, blocks[i + 1]);
      if (h) heads.push({ idx: i, level: h.level, title: cleanHeading(h.title) });
    }
  });

  // 2) PDF outline is authoritative when available
  const useOutline = res.outline && res.outline.filter((o) => o.page).length >= 2;
  if (useOutline) {
    heads.length = 0;
    const ol = res.outline!.filter((o) => o.page);
    const minLvl = Math.min(...ol.map((o) => o.level));
    for (const o of ol) {
      // locate first block on that page whose text resembles the title, else the first block of the page
      const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '');
      const target = norm(o.title).slice(0, 24);
      let idx = blocks.findIndex((b) => b.page === o.page && target && norm(b.text).startsWith(target.slice(0, Math.min(12, target.length))));
      if (idx < 0) idx = blocks.findIndex((b) => (b.page ?? 0) >= o.page!);
      if (idx < 0) continue;
      heads.push({ idx, level: o.level - minLvl + 1, title: o.title });
    }
    heads.sort((a, b) => a.idx - b.idx);
  }

  // slide-deck sections
  if (!useOutline && res.sections) {
    for (const s of res.sections) {
      const idx = blocks.findIndex((b) => (b.page ?? 0) >= s.firstPage);
      if (idx >= 0) heads.push({ idx, level: 0, title: s.title });
    }
    heads.sort((a, b) => a.idx - b.idx || a.level - b.level);
  }

  // 3) normalize levels so the top level present becomes "chapter" (1)
  const levels = [...new Set(heads.map((h) => h.level))].sort((a, b) => a - b);
  // ignore a top level used only once (book title) when deeper levels exist
  if (levels.length > 1 && heads.filter((h) => h.level === levels[0]).length === 1 && heads.findIndex((h) => h.level === levels[0]) === 0) {
    const only = heads.find((h) => h.level === levels[0])!;
    if (!res.meta.title) res.meta.title = only.title;
    heads.splice(heads.indexOf(only), 1);
    levels.shift();
  }
  const levelMap = new Map(levels.map((l, i) => [l, Math.min(i + 1, 3)]));
  for (const h of heads) h.level = levelMap.get(h.level) || 3;

  // 4) build tree
  const toc: TocNode[] = [];
  const out: StructuredBlock[] = [];
  const headAt = new Map(heads.map((h) => [h.idx, h]));
  let path: TocNode[] = [];
  const mk = (title: string, level: number, page: number | null): TocNode => {
    const ex = EXCLUDE_RE.test(title.replace(/^(chapter|part|unit)\s+\S+\s*[.:—–-]?\s*/i, '').trim());
    return { id: uid('n'), level, title, pageStart: page, pageEnd: page, sentenceCount: 0, children: [], excluded: ex || undefined, excludedReason: ex ? 'Reference/index matter — excluded from generation by default' : undefined };
  };
  let front = null as TocNode | null;
  blocks.forEach((b, i) => {
    const h = headAt.get(i);
    if (h) {
      const node = mk(h.title, h.level, b.page);
      if (front && path[0] === front) path = [];
      while (path.length && path[path.length - 1].level >= h.level) path.pop();
      if (!path.length) {
        node.level = 1;
        toc.push(node);
        path = [node];
      } else {
        path[path.length - 1].children.push(node);
        path.push(node);
      }
      const norm = (x: string) => x.toLowerCase().replace(/[^a-z0-9]+/g, '');
      const isHeadingLine = b.kind === 'heading' || !useOutline || norm(b.text).startsWith(norm(h.title).slice(0, 10));
      if (isHeadingLine) return;
    }
    if (!path.length) {
      if (!front) {
        front = mk('Front Matter', 1, b.page);
        toc.push(front);
      }
      path = [front];
    }
    for (const n of path) {
      if (b.page !== null) {
        n.pageStart = n.pageStart === null ? b.page : Math.min(n.pageStart, b.page);
        n.pageEnd = n.pageEnd === null ? b.page : Math.max(n.pageEnd, b.page);
      }
    }
    out.push({ ...b, nodeIds: path.map((n) => n.id), excluded: path.some((n) => n.excluded) });
  });

  // 5) no structure at all → synthesize sections by page span or block count
  if (toc.length === 0 || (toc.length === 1 && toc[0].title === 'Front Matter' && toc[0].children.length === 0)) {
    toc.length = 0;
    const root = mk(docTitle || 'Full Text', 1, out[0]?.page ?? null);
    toc.push(root);
    const per = out.some((b) => b.page !== null) ? 'page' : 'block';
    let cur: TocNode | null = null;
    out.forEach((b, i) => {
      const bucket = per === 'page' ? Math.floor(((b.page ?? 1) - 1) / 10) : Math.floor(i / 40);
      const title = per === 'page' ? `Pages ${bucket * 10 + 1}–${bucket * 10 + 10}` : `Part ${bucket + 1}`;
      if (!cur || cur.title !== title) {
        cur = mk(title, 2, b.page);
        root.children.push(cur);
      }
      if (b.page !== null) {
        cur.pageEnd = Math.max(cur.pageEnd ?? b.page, b.page);
        root.pageEnd = Math.max(root.pageEnd ?? b.page, b.page);
      }
      b.nodeIds = [root.id, cur.id];
      b.excluded = false;
    });
    if (root.children.length === 1) {
      root.children = [];
      out.forEach((b) => (b.nodeIds = [root.id]));
    }
  }
  // everything before the first real chapter (title page, preface…) is front matter
  const chapterIdx = toc.findIndex((n) => CHAPTER_RE.test(n.title));
  if (chapterIdx > 0 && toc.filter((n) => CHAPTER_RE.test(n.title)).length >= 2) {
    for (const n of toc.slice(0, chapterIdx)) {
      if (/^(introduction|overview|prologue to|orientation)/i.test(n.title)) continue;
      const mark = (x: TocNode) => {
        x.excluded = true;
        x.excludedReason = 'Front matter — excluded from generation by default';
        x.children.forEach(mark);
      };
      mark(n);
    }
    const ex = new Set(flattenToc(toc).filter((n) => n.excluded).map((n) => n.id));
    for (const b of out) b.excluded = b.nodeIds.some((id) => ex.has(id));
  }
  // drop empty "Front Matter"
  return { toc: toc.filter((n) => !(n.title === 'Front Matter' && !out.some((b) => b.nodeIds[0] === n.id))), blocks: out };
}

export function flattenToc(toc: TocNode[]): TocNode[] {
  const out: TocNode[] = [];
  const walk = (ns: TocNode[]) => ns.forEach((n) => (out.push(n), walk(n.children)));
  walk(toc);
  return out;
}

export function findNode(toc: TocNode[], id: string): TocNode | undefined {
  return flattenToc(toc).find((n) => n.id === id);
}

export function nodePathTitles(toc: TocNode[], nodeIds: string[]): { chapter: string; section: string } {
  const flat = new Map(flattenToc(toc).map((n) => [n.id, n]));
  const titles = nodeIds.map((id) => flat.get(id)?.title).filter(Boolean) as string[];
  return { chapter: titles[0] || '', section: titles.slice(1).join(' › ') };
}
