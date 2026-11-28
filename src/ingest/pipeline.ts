import { db, getSettings, logActivity, patchDoc } from '../db';
import type { DocFormat, DocRecord, TocNode } from '../types';
import type { ExtractResult, ProgressFn } from './blocks';
import { buildStructure, flattenToc } from './structure';
import { extractKnowledge } from './knowledge';
import { extractPlain, extractRtf, extractHtml } from './extract-text';
import { uid, yieldUI } from '../lib/util';
import { wordCount } from '../lib/nlp';

export const ACCEPT = '.pdf,.doc,.docx,.ppt,.pptx,.txt,.md,.markdown,.rtf,.html,.htm,.png,.jpg,.jpeg,.webp,.bmp,.tif,.tiff,.gif';

export function detectFormat(name: string, mime = ''): DocFormat {
  const ext = name.toLowerCase().split('.').pop() || '';
  if (ext === 'pdf' || mime === 'application/pdf') return 'pdf';
  if (ext === 'docx') return 'docx';
  if (ext === 'doc') return 'doc';
  if (ext === 'pptx') return 'pptx';
  if (ext === 'ppt') return 'ppt';
  if (ext === 'rtf') return 'rtf';
  if (ext === 'md' || ext === 'markdown') return 'md';
  if (ext === 'html' || ext === 'htm') return 'html';
  if (['png', 'jpg', 'jpeg', 'webp', 'bmp', 'tif', 'tiff', 'gif'].includes(ext) || mime.startsWith('image/')) return 'image';
  if (ext === 'txt' || mime.startsWith('text/')) return 'txt';
  return 'unknown';
}

export async function extractAny(file: Blob, name: string, format: DocFormat, progress: ProgressFn): Promise<ExtractResult> {
  const settings = await getSettings();
  switch (format) {
    case 'pdf': {
      const { extractPdf } = await import('./extract-pdf');
      return extractPdf(await file.arrayBuffer(), { ocr: settings.ocrEnabled, ocrLang: settings.ocrLanguage }, progress);
    }
    case 'docx': {
      const { extractDocx } = await import('./extract-office');
      return extractDocx(await file.arrayBuffer());
    }
    case 'doc': {
      const { extractDoc } = await import('./extract-office');
      return extractDoc(await file.arrayBuffer());
    }
    case 'pptx': {
      const { extractPptx } = await import('./extract-office');
      return extractPptx(await file.arrayBuffer());
    }
    case 'ppt': {
      const { extractPpt } = await import('./extract-office');
      return extractPpt(await file.arrayBuffer());
    }
    case 'rtf':
      return extractRtf(await file.text());
    case 'html':
      return extractHtml(await file.text());
    case 'md':
      return extractPlain(await file.text(), true);
    case 'txt':
      return extractPlain(await file.text(), false);
    case 'image': {
      if (!settings.ocrEnabled) throw new Error('Image documents need OCR, which is disabled in System Settings.');
      progress(0.1, 'OPTICAL RECOGNITION ENGAGED', 'Recognizing text in image');
      const { ocrCanvas } = await import('./ocr');
      const text = await ocrCanvas(file, settings.ocrLanguage);
      const r = extractPlain(text, false);
      r.ocrPages = 1;
      r.pageCount = 1;
      r.pagesWithText = text.trim() ? 1 : 0;
      r.pageSource = 'none';
      r.warnings = ['Image document read with OCR; recognition errors are possible.'];
      return r;
    }
    default: {
      // try as text
      const text = await file.text();
      if (/[\x00-\x08]/.test(text.slice(0, 2000))) throw new Error('Unsupported binary format. Supported: PDF, DOC, DOCX, PPT, PPTX, TXT, MD, RTF, HTML, images.');
      return extractPlain(text, false);
    }
  }
}

function countSentences(toc: TocNode[], counts: Map<string, number>) {
  for (const n of flattenToc(toc)) n.sentenceCount = counts.get(n.id) || 0;
}

function emptyStats(): DocRecord['stats'] {
  return { sentences: 0, words: 0, concepts: 0, definitions: 0, enumerations: 0, attributions: 0, examples: 0, causal: 0, tables: 0 };
}

export async function createDocRecord(file: File, category = 'Uncategorized'): Promise<DocRecord> {
  const now = Date.now();
  const rec: DocRecord = {
    id: uid('doc'), title: file.name.replace(/\.[^.]+$/, ''), author: '', year: '', publisher: '', category, fileName: file.name,
    format: detectFormat(file.name, file.type), size: file.size, uploadedAt: now, updatedAt: now, status: 'queued',
    statusMessage: 'Waiting to be read', progress: 0, archived: false, pageCount: null, pagesIndexed: 0, pageSource: 'none', ocrPages: 0,
    toc: [], stats: emptyStats(), warnings: [],
  };
  await db.documents.put(rec);
  await db.files.put({ docId: rec.id, blob: file, name: file.name, type: file.type });
  return rec;
}

/** Full ingestion: extract → structure → knowledge → persist. */
export async function processDocument(docId: string, opts: { keepTitle?: boolean } = {}) {
  const rec = await db.documents.get(docId);
  const stored = await db.files.get(docId);
  if (!rec || !stored) return;
  const update = (patch: Partial<DocRecord>) => patchDoc(docId, { ...patch, updatedAt: Date.now() });
  let lastWrite = 0;
  const progress: ProgressFn = (f, code, message) => {
    const now = Date.now();
    if (now - lastWrite < 150 && f < 1) return;
    lastWrite = now;
    void update({ progress: f, statusMessage: message });
  };
  try {
    await update({ status: 'processing', progress: 0, statusMessage: 'Starting…', tries: (rec.tries || 0) + 1 });
    await logActivity('DOCUMENT INGESTION', `Processing “${rec.fileName}”`);
    const format = detectFormat(stored.name, stored.type);
    const limitMin = Math.max(5, Math.ceil(stored.blob.size / (1024 * 1024)) * 2);
    const ex = await Promise.race([
      extractAny(stored.blob, stored.name, format, (f, c, m) => progress(f * 0.5, c, m)),
      new Promise<never>((_, rej) => setTimeout(() => rej(new Error(`Reading took longer than ${limitMin} minutes and was stopped. The file may be damaged or password-protected.`)), limitMin * 60_000)),
    ]);
    if (!ex.blocks.length) throw new Error('No readable text was found in this file.' + (format === 'pdf' ? ' If it is a scanned book, turn on "Read scanned pages" in Settings (internet is needed the first time).' : ''));
    if (ex.blocks.reduce((a, b) => a + b.text.length, 0) < 200) ex.warnings.push('Very little text was found in this file, so only a few questions can be made from it.');
    progress(0.52, 'CHAPTER EXTRACTION', 'Detecting chapters and sections');
    await yieldUI();
    const junk = /^(un-?named|unknown|user|admin(istrator)?|owner|author|microsoft office user|untitled|document\d*|slide \d+|powerpoint presentation|title)$/i;
    if (ex.meta.author && junk.test(ex.meta.author.trim())) ex.meta.author = '';
    if (ex.meta.title && (junk.test(ex.meta.title.trim()) || /\.(docx?|pdf|pptx?)$/i.test(ex.meta.title))) ex.meta.title = '';
    const title = opts.keepTitle ? rec.title : ex.meta.title?.trim() || rec.title;
    const { toc, blocks } = buildStructure(ex, title);
    await logActivity('CHAPTER EXTRACTION COMPLETE', `“${title}”: ${toc.length} chapter(s), ${flattenToc(toc).length - toc.length} section(s)`, 'ok');
    const kn = await extractKnowledge(docId, blocks, (f, m) => progress(0.55 + f * 0.4, 'KNOWLEDGE INDEXING', m), flattenToc(toc).filter((n) => !n.excluded).map((n) => n.title));
    // mark sentences in excluded nodes so the generator can skip them
    const excludedIds = new Set(flattenToc(toc).filter((n) => n.excluded).map((n) => n.id));
    const counts = new Map<string, number>();
    for (const s of kn.sentences) for (const id of s.nodeIds) counts.set(id, (counts.get(id) || 0) + 1);
    countSentences(toc, counts);
    progress(0.96, 'SYNCHRONIZING KNOWLEDGE ARCHIVE', 'Writing to the archive');
    await db.transaction('rw', [db.sentences, db.facts, db.concepts], async () => {
      await db.sentences.where('docId').equals(docId).delete();
      await db.facts.where('docId').equals(docId).delete();
      await db.concepts.where('docId').equals(docId).delete();
      await db.sentences.bulkPut(kn.sentences);
      await db.facts.bulkPut(kn.facts);
      await db.concepts.bulkPut(kn.concepts.map((c) => ({ ...c, nodeIds: c.nodeIds })));
    });
    const words = kn.sentences.reduce((a, s) => a + wordCount(s.text), 0);
    const pagesIndexed = new Set(kn.sentences.map((s) => s.page).filter((p) => p !== null)).size;
    const stats: DocRecord['stats'] = {
      sentences: kn.sentences.length, words, concepts: kn.concepts.length,
      definitions: kn.facts.filter((f) => f.kind === 'definition').length,
      enumerations: kn.facts.filter((f) => f.kind === 'enumeration').length,
      attributions: kn.facts.filter((f) => f.kind === 'attribution').length,
      examples: kn.facts.filter((f) => f.kind === 'example').length,
      causal: kn.facts.filter((f) => f.kind === 'causal').length,
      tables: blocks.filter((b) => b.kind === 'table').length,
    };
    const warnings = [...ex.warnings];
    if (stats.definitions < 5) warnings.push('Few explicit definitions were detected; definition-based items will be limited for this document.');
    if (excludedIds.size) warnings.push(`${excludedIds.size} reference/index section(s) are excluded from generation by default.`);
    await update({
      title, author: rec.author || ex.meta.author || '', year: rec.year || ex.meta.year || '', publisher: rec.publisher || ex.meta.publisher || '',
      format, status: 'ready', progress: 1, statusMessage: 'Ready', pageCount: ex.pageCount, pagesIndexed: pagesIndexed || ex.pagesWithText,
      pageSource: ex.pageSource, pageLabels: ex.pageLabels, ocrPages: ex.ocrPages, toc, stats, warnings, tries: 0,
    });
    await logActivity('KNOWLEDGE INDEXING COMPLETE', `“${title}”: ${stats.sentences} statements, ${stats.concepts} concepts, ${stats.definitions} definitions`, 'ok');
  } catch (e) {
    console.error(e);
    const msg = (e as Error).message || String(e);
    const friendly = /password|encrypt/i.test(msg) ? 'This PDF is password-protected. Remove the password and add it again.' : /Invalid PDF|corrupt|bad XRef|unexpected end/i.test(msg) ? 'This file looks damaged or is not a valid document.' : /zip|central directory/i.test(msg) ? 'This Office file looks damaged. Re-save it in Word/PowerPoint and add it again.' : msg;
    await update({ status: 'error', statusMessage: friendly, progress: 0 });
    await logActivity('INGESTION FAILURE', `“${rec.fileName}”: ${(e as Error).message}`, 'error');
  }
}

// sequential processing queue
let queue: Promise<void> = Promise.resolve();
export function enqueue(docId: string, opts?: { keepTitle?: boolean }) {
  queue = queue.then(() => processDocument(docId, opts)).catch(() => undefined);
  return queue;
}

export async function replaceDocumentFile(docId: string, file: File) {
  await db.files.put({ docId, blob: file, name: file.name, type: file.type });
  await patchDoc(docId, { fileName: file.name, size: file.size, format: detectFormat(file.name, file.type), status: 'queued', statusMessage: 'Waiting to be re-read', updatedAt: Date.now() });
  // questions generated from the old version need verification
  const qs = await db.questions.where('docIds').equals(docId).toArray();
  await db.questions.bulkPut(qs.map((q) => ({ ...q, tags: Array.from(new Set([...q.tags, 'source-replaced'])), updatedAt: Date.now() })));
  await logActivity('DOCUMENT REPLACED', `${file.name} — ${qs.length} existing question(s) tagged “source-replaced” for verification`, 'warn');
  return enqueue(docId, { keepTitle: true });
}

/** Resume any documents left mid-processing when the app was closed. */
export async function resumePending() {
  const pending = await db.documents.where('status').anyOf('queued', 'processing').toArray();
  for (const d of pending) {
    if ((d.tries || 0) >= 2) {
      // it was interrupted twice (e.g. the tab crashed on this file) — don't loop forever
      await patchDoc(d.id, { status: 'error', statusMessage: 'Reading was interrupted twice. The file may be too large or damaged. Use “Re-read” to try once more.', progress: 0 });
      continue;
    }
    enqueue(d.id, { keepTitle: d.title !== d.fileName.replace(/\.[^.]+$/, '') });
  }
}
