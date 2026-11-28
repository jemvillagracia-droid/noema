// Builds the generation context: which statements, facts and concepts fall inside the
// user's selection (book / chapters / sections / pages / topic).
import { db } from '../db';
import type { Concept, DocRecord, Fact, Level, Scope, Sentence, SourceRef } from '../types';
import { flattenToc, nodePathTitles } from '../ingest/structure';
import { containsTerm, cosine, Idf, type Vec, wordCount } from '../lib/nlp';
import type { Rng } from '../lib/util';

export interface GenContext {
  rng: Rng;
  level: Level;
  mcqOptions: 4 | 5;
  blanks: number;
  essayPoints: number;
  distinctCap: number;
  docs: Map<string, DocRecord>;
  sentences: Sentence[]; // in scope
  scopeIds: Set<string>;
  sentById: Map<string, Sentence>; // all sentences of involved docs
  docSentences: Map<string, Sentence[]>; // ordered, per doc
  facts: Fact[]; // in scope
  allFacts: Fact[]; // all facts of involved docs
  concepts: Concept[]; // in scope
  pool: Concept[]; // all concepts of involved docs (distractor pool)
  conceptById: Map<string, Concept>;
  idf: Idf;
  vecCache: Map<string, Vec>;
  usedConcepts: Map<string, number>;
  usedFacts: Set<string>;
  usedSentences: Set<string>;
  chapterUse: Map<string, number>;
  /** Bloom level of the item currently being generated (drives stem wording). */
  bloom?: import('../types').Bloom;
  minImportance: number;
}

export function scopeDescription(scopes: Scope[], docs: Map<string, DocRecord>, topic: string): string {
  const parts = scopes.map((s) => {
    const d = docs.get(s.docId);
    if (!d) return '';
    const flat = new Map(flattenToc(d.toc).map((n) => [n.id, n]));
    const nodes = s.nodeIds.map((id) => flat.get(id)?.title).filter(Boolean);
    const range = s.pageFrom || s.pageTo ? ` pp. ${s.pageFrom ?? 1}–${s.pageTo ?? '∞'}` : '';
    return `${d.title}${nodes.length ? ` — ${nodes.length > 3 ? `${nodes.length} selected parts` : nodes.join('; ')}` : ' — entire document'}${range}`;
  });
  return parts.filter(Boolean).join(' + ') + (topic ? ` · topic “${topic}”` : '');
}

export async function buildContext(
  scopes: Scope[], topic: string, rng: Rng, opts: { level: Level; mcqOptions: 4 | 5; blanks: number; essayPoints: number; distinctCap: number },
): Promise<GenContext> {
  const docIds = [...new Set(scopes.map((s) => s.docId))];
  const docs = new Map<string, DocRecord>();
  for (const id of docIds) {
    const d = await db.documents.get(id);
    if (d) docs.set(id, d);
  }
  const all: Sentence[] = [];
  const docSentences = new Map<string, Sentence[]>();
  const facts: Fact[] = [];
  const pool: Concept[] = [];
  for (const id of docs.keys()) {
    const ss = await db.sentences.where('docId').equals(id).sortBy('idx');
    docSentences.set(id, ss);
    all.push(...ss);
    facts.push(...(await db.facts.where('docId').equals(id).toArray()));
    pool.push(...(await db.concepts.where('docId').equals(id).toArray()));
  }
  const sentById = new Map(all.map((s) => [s.id, s]));

  // scope filter
  const inScope = new Set<string>();
  for (const sc of scopes) {
    const d = docs.get(sc.docId);
    if (!d) continue;
    const flat = flattenToc(d.toc);
    const excluded = new Set(flat.filter((n) => n.excluded).map((n) => n.id));
    // selecting a parent selects its descendants
    const selected = new Set<string>();
    if (sc.nodeIds.length) {
      const byId = new Map(flat.map((n) => [n.id, n]));
      const add = (id: string) => {
        selected.add(id);
        byId.get(id)?.children.forEach((c) => add(c.id));
      };
      sc.nodeIds.forEach(add);
    }
    for (const s of docSentences.get(sc.docId) || []) {
      if (sc.nodeIds.length) {
        if (!s.nodeIds.some((n) => selected.has(n))) continue;
      } else if (s.nodeIds.some((n) => excluded.has(n))) continue;
      if (sc.pageFrom && (s.page === null || s.page < sc.pageFrom)) continue;
      if (sc.pageTo && (s.page === null || s.page > sc.pageTo)) continue;
      inScope.add(s.id);
    }
  }
  // topic filter
  if (topic.trim()) {
    const t = topic.trim();
    const nodesWithTitle = new Set<string>();
    for (const d of docs.values()) for (const n of flattenToc(d.toc)) if (containsTerm(n.title, t)) nodesWithTitle.add(n.id);
    const topicConcepts = pool.filter((c) => containsTerm(c.term, t) || (c.definition && containsTerm(c.definition, t)));
    const keep = new Set<string>();
    for (const id of inScope) {
      const s = sentById.get(id)!;
      if (containsTerm(s.text, t) || s.nodeIds.some((n) => nodesWithTitle.has(n))) keep.add(id);
    }
    for (const c of topicConcepts) {
      if (c.definitionSentenceId && inScope.has(c.definitionSentenceId)) keep.add(c.definitionSentenceId);
      for (const m of c.mentionSentenceIds) if (inScope.has(m)) keep.add(m);
    }
    inScope.clear();
    keep.forEach((k) => inScope.add(k));
  }
  // noise (meta-text, exercises, captions, fragments…) is never quiz material
  for (const id of [...inScope]) if (sentById.get(id)?.noise) inScope.delete(id);
  const sentences = all.filter((s) => inScope.has(s.id));
  const scopeFacts = facts.filter((f) => f.sentenceIds.some((id) => inScope.has(id)));
  const concepts = pool.filter(
    (c) => (c.definitionSentenceId && inScope.has(c.definitionSentenceId)) || (!c.definitionSentenceId && c.mentionSentenceIds.some((m) => inScope.has(m))) || (c.kind === 'person' && c.mentionSentenceIds.some((m) => inScope.has(m))),
  );
  const idf = new Idf();
  for (const s of all) idf.add(s.text);
  return {
    rng, ...opts, docs, sentences, scopeIds: inScope, sentById, docSentences, facts: scopeFacts, allFacts: facts, concepts, pool, conceptById: new Map(pool.map((c) => [c.id, c])),
    idf, vecCache: new Map(), usedConcepts: new Map(), usedFacts: new Set(), usedSentences: new Set(), chapterUse: new Map(),
    minImportance: importanceFloor(concepts),
  };
}

export function conceptVec(ctx: GenContext, c: Concept): Vec {
  let v = ctx.vecCache.get(c.id);
  if (!v) {
    const mention = c.mentionSentenceIds.slice(0, 3).map((id) => ctx.sentById.get(id)?.text || '').join(' ');
    const text = c.kind === 'person' ? `${c.works.join(' ')} ${mention}` : `${c.term} ${c.definition || ''} ${c.definition || ''} ${mention}`;
    v = ctx.idf.vec(text);
    ctx.vecCache.set(c.id, v);
  }
  return v;
}

export function conceptSim(ctx: GenContext, a: Concept, b: Concept): number {
  return cosine(conceptVec(ctx, a), conceptVec(ctx, b));
}

export function textSim(ctx: GenContext, a: string, b: string): number {
  return cosine(ctx.idf.vec(a), ctx.idf.vec(b));
}

export function sourceRef(ctx: GenContext, sentenceIds: string[]): SourceRef {
  const ss = sentenceIds.map((id) => ctx.sentById.get(id)).filter(Boolean) as Sentence[];
  const s0 = ss[0];
  const d = s0 ? ctx.docs.get(s0.docId) : undefined;
  const titles = d && s0 ? nodePathTitles(d.toc, s0.nodeIds) : { chapter: '', section: '' };
  const page = s0?.page ?? null;
  return {
    docId: s0?.docId || '', docTitle: d?.title || '', nodeIds: s0?.nodeIds || [], chapter: titles.chapter, section: titles.section, page,
    pageLabel: page !== null && d?.pageLabels ? d.pageLabels[page - 1] : undefined, sentenceIds, passage: ss.map((s) => s.text).join(' '),
  };
}

export function citeShort(ref: SourceRef): string {
  const parts = [ref.docTitle, ref.chapter, ref.section].filter(Boolean);
  const pg = ref.page !== null ? `, p. ${ref.pageLabel || ref.page}` : '';
  return parts.join(' › ') + pg;
}

/** Neighboring sentences for "inspect source passage". */
export function passageContext(ctx: GenContext, sentenceId: string, radius = 2): Sentence[] {
  const s = ctx.sentById.get(sentenceId);
  if (!s) return [];
  const list = ctx.docSentences.get(s.docId) || [];
  const i = list.findIndex((x) => x.id === s.id);
  return list.slice(Math.max(0, i - radius), i + radius + 1);
}

export function chapterOf(c: { nodeIds: string[] }): string {
  return c.nodeIds[0] || '';
}

export function isUsable(def?: string) {
  return !!def && wordCount(def) >= 3 && wordCount(def) <= 45;
}

/** Concepts below this importance are not used as question targets (they may still serve as distractors). */
function importanceFloor(cs: Concept[]): number {
  const vals = cs.filter((c) => c.definition || c.kind === 'person').map((c) => c.salience).sort((a, b) => a - b);
  if (vals.length < 8) return 0;
  return Math.max(1.2, vals[Math.floor(vals.length * 0.15)]);
}
