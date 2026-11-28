// NOEMA-Q — rule-based question generators. Every item is built from statements found in the
// uploaded sources; distractors are other concepts' source-defined content, never invented facts.
import type { Bloom, Concept, Fact, Option, QFormat, RubricCriterion, SourceRef } from '../types';
import { citeShort, conceptSim, type GenContext, isUsable, sourceRef, textSim } from './context';
import {
  capFirst, containsTerm, ensurePeriod, joinList, lowerFirst, maskTerm, neutralizeArticles, normAnswer, stems, stripEndPunct, termKey, termRegex, wordCount,
} from '../lib/nlp';
import { uid } from '../lib/util';

export interface Features {
  distractorSim: number | null;
  negative: boolean;
  concepts: number;
  chapters: number;
  inference: boolean;
  statements?: number;
  nearNeighbor: boolean;
  verbatim: boolean;
  notes: string[];
}

export interface Draft {
  format: QFormat;
  approach: string;
  approachLabel: string;
  bloom: Bloom;
  stem: string;
  options?: Option[];
  answer: string;
  blanks?: { answer: string; alternatives: string[] }[];
  alternatives?: string[];
  modelAnswer?: string;
  essentialConcepts?: string[];
  rubric?: RubricCriterion[];
  points: number;
  explanation: string;
  conceptTested: string;
  background: string;
  basis: 'direct' | 'inference';
  sources: SourceRef[];
  conceptIds: string[];
  features: Features;
}

export interface Generator {
  id: string;
  label: string;
  format: QFormat;
  blooms: Bloom[];
  run: (ctx: GenContext) => Draft | null;
}

const ROMAN = ['I', 'II', 'III', 'IV', 'V'];
/** "the stages of psychosexual development", or just the subject when the list has no named type */
function listName(f: Fact) {
  return f.head === 'components' || !f.head ? f.subject! : `the ${f.head} of ${f.subject}`;
}

// ─────────────────────────── helpers ───────────────────────────
function opt(text: string, correct: boolean, rationale: string, conceptId?: string): Option {
  return { id: uid('o'), text: ensureNoPeriod(text), correct, rationale, conceptId };
}
function ensureNoPeriod(s: string) {
  return stripEndPunct(s);
}
function display(term: string) {
  return /^[a-z]/.test(term) ? capFirst(term) : term;
}
function defText(c: Concept) {
  return lowerFirst(stripEndPunct(c.definition || ''));
}
function feats(p: Partial<Features>): Features {
  return { distractorSim: null, negative: false, concepts: 1, chapters: 1, inference: false, nearNeighbor: false, verbatim: true, notes: [], ...p };
}
function chapters(cs: { nodeIds: string[] }[]) {
  return new Set(cs.map((c) => c.nodeIds[0])).size;
}
function mentionOther(c: Concept, other: Concept) {
  return [other.term, ...other.aliases].some((t) => t.length > 2 && c.definition && containsTerm(c.definition, t));
}
function overlapKeys(a: Concept, b: Concept) {
  const ka = termKey(a.term), kb = termKey(b.term);
  if (ka === kb) return true;
  const aw = ka.split(' '), bw = kb.split(' ');
  // "cognitive therapy" vs "cognitive behavioral therapy" are fine; "therapy" vs "cognitive therapy" are not
  if (aw.length === 1 && bw.includes(aw[0])) return true;
  if (bw.length === 1 && aw.includes(bw[0])) return true;
  return a.aliases.some((x) => normAnswer(x) === normAnswer(b.term)) || b.aliases.some((x) => normAnswer(x) === normAnswer(a.term));
}

/** Least-used first, then random — spreads coverage across the selected material. */
/** Importance of a target: concept salience, or a fixed weight for fact types. */
function weightOf(ctx: GenContext, x: unknown): number {
  const o = x as { salience?: number; kind?: string; verb?: string; items?: string[] };
  if (typeof o.salience === 'number') return o.salience;
  switch (o.kind) {
    case 'attribution': return o.verb === 'claim' ? 3 : 4;
    case 'enumeration': return 3 + Math.min(2, (o.items?.length || 0) / 3);
    case 'example': return 4;
    case 'causal': return 3;
    default: return 2;
  }
}
/** Order targets: unused first, then least-covered chapter, then most important (with mild variety). */
function chooseTargets<T>(ctx: GenContext, list: T[], key: (t: T) => string): T[] {
  const nodeOf = (t: T) => ((t as { nodeIds?: string[] }).nodeIds || [])[0] || '';
  const scored = list
    .filter((t) => !('salience' in (t as object)) || (t as unknown as Concept).kind === 'person' || weightOf(ctx, t) >= ctx.minImportance)
    .map((t) => ({ t, used: ctx.usedConcepts.get(key(t)) || 0, ch: ctx.chapterUse.get(nodeOf(t)) || 0, w: weightOf(ctx, t) + ctx.rng.next() * 1.2 }));
  scored.sort((a, b) => a.used - b.used || a.ch - b.ch || b.w - a.w);
  return scored.map((x) => x.t);
}
function markUsed(ctx: GenContext, ...keys: string[]) {
  for (const k of keys) ctx.usedConcepts.set(k, (ctx.usedConcepts.get(k) || 0) + 1);
}

/** Distractor selection policy: similarity band and chapter locality scale with difficulty. */
export function pickConcepts(
  ctx: GenContext, target: Concept, candidates: Concept[], k: number, filter: (c: Concept) => boolean = () => true,
): { picked: Concept[]; meanSim: number; near: boolean } | null {
  const cap = ctx.distinctCap;
  const scored = candidates
    .filter((c) => c.id !== target.id && !overlapKeys(c, target) && filter(c))
    .map((c) => {
      const sim = conceptSim(ctx, target, c);
      const sameCh = c.nodeIds[0] === target.nodeIds[0];
      return { c, sim, sameCh };
    })
    .filter((x) => x.sim <= cap);
  // de-duplicate by key
  const seen = new Set<string>();
  const uniq = scored.filter((x) => (seen.has(x.c.key) ? false : (seen.add(x.c.key), true)));
  if (uniq.length < k) return null;
  const L = ctx.level;
  let chosen: typeof uniq;
  if (L === 1) {
    const ranked = uniq.sort((a, b) => a.sim + (a.sameCh ? 0.3 : 0) - (b.sim + (b.sameCh ? 0.3 : 0)));
    chosen = ctx.rng.shuffle(ranked.slice(0, Math.max(k, Math.ceil(ranked.length / 2)))).slice(0, k);
  } else if (L === 2) {
    chosen = ctx.rng.shuffle(uniq).slice(0, k);
  } else {
    const bonus = L >= 5 ? 0.15 : 0.1;
    const ranked = uniq.sort((a, b) => b.sim + (b.sameCh ? bonus : 0) - (a.sim + (a.sameCh ? bonus : 0)));
    const window = L === 3 ? Math.max(k * 2, 6) : L === 4 ? Math.max(k + 2, Math.ceil(k * 1.6)) : L === 5 ? k + 1 : k;
    chosen = ctx.rng.shuffle(ranked.slice(0, window)).slice(0, k);
  }
  const meanSim = chosen.reduce((a, x) => a + x.sim, 0) / chosen.length;
  return { picked: chosen.map((x) => x.c), meanSim, near: L >= 5 };
}

function sameKind(t: Concept) {
  return (c: Concept) => (t.kind === 'person' ? c.kind === 'person' : c.kind !== 'person');
}

/** Relative-clause analysis: "a defense mechanism in which X" → { category, clause } */
export function splitDefinition(def: string): { category: string; link: string; clause: string } | null {
  const m = /^(?:a|an|the)\s+((?:[\w'-]+\s){0,4}?[\w'-]+)\s+(in which|whereby|by which|through which|wherein)\s+(.{12,})$/i.exec(stripEndPunct(def));
  if (!m) return null;
  if (wordCount(m[1]) > 5) return null;
  return { category: m[1].toLowerCase(), link: m[2].toLowerCase(), clause: m[3] };
}

function background(ctx: GenContext, c: Concept, exclude: string[] = []): string {
  const others = c.mentionSentenceIds.filter((id) => !exclude.includes(id) && id !== c.definitionSentenceId).slice(0, 2);
  const txt = others.map((id) => ctx.sentById.get(id)?.text).filter(Boolean).join(' ');
  const ref = c.definitionSentenceId ? sourceRef(ctx, [c.definitionSentenceId]) : others[0] ? sourceRef(ctx, [others[0]]) : null;
  const loc = ref ? `Discussed in ${[ref.chapter, ref.section].filter(Boolean).join(' › ')}.` : '';
  return [loc, txt].filter(Boolean).join(' ');
}

function defRationale(ctx: GenContext, c: Concept): string {
  if (!c.definition) return `${display(c.term)} appears in the source but does not match this description.`;
  const ref = c.definitionSentenceId ? citeShort(sourceRef(ctx, [c.definitionSentenceId])) : '';
  return `${display(c.term)} is defined as ${defText(c)}${ref ? ` (${ref})` : ''}.`;
}

function definitionConcepts(ctx: GenContext, pool = ctx.concepts) {
  return pool.filter((c) => c.kind !== 'person' && isUsable(c.definition) && !containsTerm(c.definition!, c.term));
}

// ─────────────────────────── MCQ generators ───────────────────────────
const mcqDefinition: Generator = {
  id: 'mcq.definition', label: 'Definition-based', format: 'mcq', blooms: ['remember', 'understand'],
  run(ctx) {
    for (const t of chooseTargets(ctx, definitionConcepts(ctx), (c) => c.id)) {
      const pool = definitionConcepts(ctx, ctx.pool).filter((c) => !mentionOther(c, t) && !mentionOther(t, c));
      const d = pickConcepts(ctx, t, pool, ctx.mcqOptions - 1, sameKind(t));
      if (!d) continue;
      const src = sourceRef(ctx, [t.definitionSentenceId!]);
      const understand = ctx.bloom === 'understand' || ctx.level >= 3;
      const stems3 = understand
        ? [`Which statement best explains what ${t.term} means?`, `Which of the following most accurately describes ${t.term}?`, `A classmate asks what ${t.term} is. Which explanation is correct?`]
        : [`What is ${t.term}?`, `Which of the following best defines ${t.term}?`, `${display(t.term)} is best described as:`];
      const stem = ctx.rng.pick(stems3);
      const options = [opt(capFirst(defText(t)), true, `Correct. ${defRationale(ctx, t)}`, t.id), ...d.picked.map((c) => opt(capFirst(defText(c)), false, `Incorrect — this describes ${c.term}, not ${t.term}. ${defRationale(ctx, c)}`, c.id))];
      markUsed(ctx, t.id);
      return {
        format: 'mcq', approach: this.id, approachLabel: this.label, bloom: understand ? 'understand' : 'remember', stem, options, answer: options[0].text,
        explanation: `${display(t.term)} is ${defText(t)}. The remaining options are the definitions of related concepts (${d.picked.map((c) => c.term).join(', ')}), so each describes a different construct.`,
        conceptTested: t.term, background: background(ctx, t), basis: 'direct', sources: [src], conceptIds: [t.id, ...d.picked.map((c) => c.id)], points: 1,
        features: feats({ distractorSim: d.meanSim, nearNeighbor: d.near, concepts: 1 + d.picked.length, chapters: chapters([t, ...d.picked]) }),
      };
    }
    return null;
  },
};

const mcqTermFromDef: Generator = {
  id: 'mcq.term', label: 'Concept identification from description', format: 'mcq', blooms: ['remember', 'understand'],
  run(ctx) {
    for (const t of chooseTargets(ctx, definitionConcepts(ctx), (c) => c.id)) {
      const pool = ctx.pool.filter((c) => c.kind !== 'person' && !containsTerm(t.definition!, c.term));
      const d = pickConcepts(ctx, t, pool, ctx.mcqOptions - 1, sameKind(t));
      if (!d) continue;
      const src = sourceRef(ctx, [t.definitionSentenceId!]);
      const sd = splitDefinition(t.definition!);
      const stem = sd && ctx.level >= 2 && d.picked.some((c) => c.definition && splitDefinition(c.definition)?.category === sd.category)
        ? `Which ${sd.category} is characterized by the following: ${sd.clause}?`
        : ctx.rng.pick([`Which term refers to ${defText(t)}?`, `“${capFirst(defText(t))}.” This statement describes which concept?`]);
      const options = [opt(display(t.term), true, `Correct. ${defRationale(ctx, t)}`, t.id), ...d.picked.map((c) => opt(display(c.term), false, `Incorrect. ${defRationale(ctx, c)}`, c.id))];
      markUsed(ctx, t.id);
      return {
        format: 'mcq', approach: this.id, approachLabel: this.label, bloom: 'remember', stem, options, answer: options[0].text,
        explanation: `The description matches the source's definition of ${t.term}: “${ctx.sentById.get(t.definitionSentenceId!)?.text}”`,
        conceptTested: t.term, background: background(ctx, t), basis: 'direct', sources: [src], conceptIds: [t.id, ...d.picked.map((c) => c.id)], points: 1,
        features: feats({ distractorSim: d.meanSim, nearNeighbor: d.near, concepts: 1 + d.picked.length, chapters: chapters([t, ...d.picked]) }),
      };
    }
    return null;
  },
};

function attributionFacts(ctx: GenContext, claim: boolean) {
  return ctx.facts.filter((f) => f.kind === 'attribution' && (claim ? f.verb === 'claim' : f.verb !== 'claim'));
}
function personFor(ctx: GenContext, name: string): Concept | undefined {
  return ctx.pool.find((c) => c.kind === 'person' && (c.term === name || c.aliases.includes(name) || c.term.endsWith(' ' + name)));
}
function verbPhrase(verb: string) {
  const v = verb.toLowerCase();
  if (v === 'coined') return 'coined the term';
  if (v === 'associated') return 'is associated with';
  return v;
}

const mcqAttribution: Generator = {
  id: 'mcq.attribution', label: 'Theorist attribution', format: 'mcq', blooms: ['remember', 'understand'],
  run(ctx) {
    const persons = ctx.pool.filter((c) => c.kind === 'person');
    for (const f of chooseTargets(ctx, [...attributionFacts(ctx, false), ...attributionFacts(ctx, true)], (f) => f.id)) {
      const p = personFor(ctx, f.person!);
      if (!p) continue;
      const others = persons.filter((q) => q.id !== p.id && !q.works.some((w) => normAnswer(w) === normAnswer(f.work!)));
      const d = pickConcepts(ctx, p, others, ctx.mcqOptions - 1);
      if (!d) continue;
      const claim = f.verb === 'claim';
      const stem = claim ? `Which theorist ${ctx.level >= 3 ? 'held the position' : 'argued'} that ${stripEndPunct(lowerFirst(f.work!))}?` : f.verb === 'associated' ? `${capFirst(f.work!)} is associated with which theorist?` : `Who ${verbPhrase(f.verb!)} ${f.work}?`;
      const src = sourceRef(ctx, f.sentenceIds);
      const options = [
        opt(p.term, true, `Correct. The source states: “${src.passage}”`, p.id),
        ...d.picked.map((q) => opt(q.term, false, `Incorrect. ${q.term} is associated with ${q.works.length ? joinList(q.works.slice(0, 2)) : 'other contributions in the source'}, not with this ${claim ? 'position' : 'work'}.`, q.id)),
      ];
      markUsed(ctx, f.id);
      return {
        format: 'mcq', approach: this.id, approachLabel: this.label, bloom: claim ? 'understand' : 'remember', stem, options, answer: p.term,
        explanation: `${p.term} ${claim ? `argued that ${lowerFirst(stripEndPunct(f.work!))}` : `${verbPhrase(f.verb!)} ${f.work}`}, according to ${citeShort(src)}.`,
        conceptTested: `${p.term} — ${f.work}`, background: background(ctx, p, f.sentenceIds), basis: 'direct', sources: [src], conceptIds: [p.id, ...d.picked.map((c) => c.id)], points: 1,
        features: feats({ distractorSim: d.meanSim, nearNeighbor: d.near, concepts: d.picked.length + 1 }),
      };
    }
    return null;
  },
};

function enumFacts(ctx: GenContext, min = 3) {
  return ctx.facts.filter((f) => f.kind === 'enumeration' && f.items && f.items.length >= min && f.subject);
}
function outsiders(ctx: GenContext, f: Fact, n: number): { text: string; why: string; c?: Concept }[] {
  const inList = new Set(f.items!.map(normAnswer));
  const enumSentence = ctx.sentById.get(f.sentenceIds[0])?.text || '';
  const out: { text: string; why: string; c?: Concept; score: number }[] = [];
  // items of other enumerations (same head preferred)
  for (const g of ctx.allFacts.filter((g) => g.kind === 'enumeration' && g.id !== f.id)) {
    for (const it of g.items || []) {
      if (inList.has(normAnswer(it)) || containsTerm(enumSentence, it)) continue;
      out.push({ text: it, why: `${capFirst(it)} is one of the ${g.head} of ${g.subject || 'another construct'}, not of ${f.subject}.`, score: (g.head === f.head ? 1 : 0) + textSim(ctx, it + ' ' + g.subject, f.items!.join(' ') + ' ' + f.subject) });
    }
  }
  // concepts discussed nearby
  for (const c of ctx.pool) {
    if (c.kind === 'person' || inList.has(normAnswer(c.term)) || containsTerm(enumSentence, c.term) || wordCount(c.term) > 5) continue;
    if (f.items!.some((it) => containsTerm(c.term, it) || containsTerm(it, c.term))) continue;
    out.push({ text: c.term, why: `${display(c.term)} is discussed in the source${c.definition ? ` as ${defText(c)}` : ''}, but it is not listed among the ${f.head} of ${f.subject}.`, c, score: (c.nodeIds[0] === f.nodeIds[0] ? 0.5 : 0) + textSim(ctx, c.term + ' ' + (c.definition || ''), f.items!.join(' ') + ' ' + f.subject) });
  }
  const seen = new Set<string>();
  const uniq = out.filter((o) => (seen.has(normAnswer(o.text)) ? false : (seen.add(normAnswer(o.text)), true)));
  uniq.sort((a, b) => (ctx.level >= 4 ? b.score - a.score : ctx.level <= 1 ? a.score - b.score : 0));
  const window = ctx.level >= 5 ? n : ctx.level >= 3 ? n * 2 : uniq.length;
  return ctx.rng.shuffle(uniq.slice(0, Math.max(n, window))).slice(0, n);
}

const mcqEnumMember: Generator = {
  id: 'mcq.enum-member', label: 'Classification membership', format: 'mcq', blooms: ['remember', 'understand'],
  run(ctx) {
    for (const f of chooseTargets(ctx, enumFacts(ctx, 2), (f) => f.id)) {
      const outs = outsiders(ctx, f, ctx.mcqOptions - 1);
      if (outs.length < ctx.mcqOptions - 1) continue;
      const key = ctx.rng.pick(f.items!);
      const src = sourceRef(ctx, f.sentenceIds);
      const options = [opt(display(key), true, `Correct. The source lists the ${f.head} of ${f.subject} as ${joinList(f.items!)}.`), ...outs.map((o) => opt(display(o.text), false, `Incorrect. ${o.why}`, o.c?.id))];
      markUsed(ctx, f.id);
      return {
        format: 'mcq', approach: this.id, approachLabel: this.label, bloom: 'remember', stem: f.head === 'components' ? `Which of the following is included in ${f.subject}?` : `Which of the following is one of ${listName(f)}?`, options, answer: options[0].text,
        explanation: `According to ${citeShort(src)}, the ${f.head} of ${f.subject} are ${joinList(f.items!)}. Only “${key}” belongs to that list.`,
        conceptTested: `${f.head} of ${f.subject}`, background: src.passage, basis: 'direct', sources: [src], conceptIds: outs.map((o) => o.c?.id).filter(Boolean) as string[], points: 1,
        features: feats({ distractorSim: null, concepts: f.items!.length }),
      };
    }
    return null;
  },
};

const mcqEnumException: Generator = {
  id: 'mcq.enum-except', label: 'Exception-based (NOT)', format: 'mcq', blooms: ['analyze', 'understand'],
  run(ctx) {
    for (const f of chooseTargets(ctx, enumFacts(ctx, ctx.mcqOptions - 1), (f) => f.id)) {
      const [out] = outsiders(ctx, f, 1);
      if (!out) continue;
      const members = ctx.rng.shuffle(f.items!).slice(0, ctx.mcqOptions - 1);
      const src = sourceRef(ctx, f.sentenceIds);
      const options = [opt(display(out.text), true, `Correct — this is the exception. ${out.why}`, out.c?.id), ...members.map((m) => opt(display(m), false, `Incorrect — ${m} is one of the ${f.head} of ${f.subject} listed in the source.`))];
      markUsed(ctx, f.id);
      return {
        format: 'mcq', approach: this.id, approachLabel: this.label, bloom: 'analyze', stem: f.head === 'components' ? `Which of the following is NOT included in ${f.subject}?` : `Which of the following is NOT one of ${listName(f)}?`, options, answer: options[0].text,
        explanation: `The source identifies the ${f.head} of ${f.subject} as ${joinList(f.items!)} (${citeShort(src)}). ${out.why}`,
        conceptTested: `${f.head} of ${f.subject}`, background: src.passage, basis: 'direct', sources: [src], conceptIds: out.c ? [out.c.id] : [], points: 1,
        features: feats({ negative: true, concepts: f.items!.length + 1 }),
      };
    }
    return null;
  },
};

const mcqEnumSequence: Generator = {
  id: 'mcq.enum-set', label: 'Complete set / sequence', format: 'mcq', blooms: ['understand', 'analyze'],
  run(ctx) {
    for (const f of chooseTargets(ctx, enumFacts(ctx, 3), (f) => f.id)) {
      const ordered = /stage|phase|step|level|period/.test(f.head || '');
      if (!ordered && ctx.level < 3) continue; // unordered "complete list" items are only used at higher levels
      const items = f.items!;
      const outs = outsiders(ctx, f, 3);
      const variants: { text: string; why: string }[] = [];
      if (ordered) {
        for (let k = 0; k < 6 && variants.length < ctx.mcqOptions - 1; k++) {
          const p = ctx.rng.shuffle(items);
          if (p.join() !== items.join() && !variants.some((v) => v.text === capFirst(p.join(', ')))) variants.push({ text: capFirst(p.join(', ')), why: 'The elements are correct but the sequence differs from the order given in the source.' });
        }
      }
      for (const o of outs) {
        if (variants.length >= ctx.mcqOptions - 1) break;
        const r = items.slice();
        r[ctx.rng.int(r.length)] = lowerFirst(o.text);
        variants.push({ text: capFirst(r.join(', ')), why: `Contains “${o.text}”, which is not one of the ${f.head} of ${f.subject}. ${o.why}` });
      }
      if (variants.length < ctx.mcqOptions - 1) continue;
      const src = sourceRef(ctx, f.sentenceIds);
      const options = [opt(capFirst(items.join(', ')), true, `Correct. The source states: “${src.passage}”`), ...variants.slice(0, ctx.mcqOptions - 1).map((v) => opt(v.text, false, `Incorrect. ${v.why}`))];
      markUsed(ctx, f.id);
      return {
        format: 'mcq', approach: this.id, approachLabel: this.label, bloom: ordered ? 'understand' : 'analyze',
        stem: ordered ? `What is the correct sequence of ${listName(f)}?` : `Which option correctly and completely lists ${listName(f)}?`,
        options, answer: options[0].text, explanation: `The ${f.head} of ${f.subject} are ${joinList(items)} (${citeShort(src)}).`,
        conceptTested: `${f.head} of ${f.subject}`, background: src.passage, basis: 'direct', sources: [src], conceptIds: [], points: 1,
        features: feats({ concepts: items.length, notes: ordered ? ['Requires knowing the exact sequence'] : ['Requires discriminating a complete set from near-complete sets'] }),
      };
    }
    return null;
  },
};

const mcqCloze: Generator = {
  id: 'mcq.cloze', label: 'Statement completion', format: 'mcq', blooms: ['remember', 'understand'],
  run(ctx) {
    const cands = ctx.concepts.filter((c) => c.kind !== 'person');
    for (const t of chooseTargets(ctx, cands, (c) => c.id)) {
      const sids = t.mentionSentenceIds.filter((id) => ctx.scopeIds.has(id) && !ctx.usedSentences.has(id) && (ctx.level >= 3 ? id !== t.definitionSentenceId : true));
      for (const sid of ctx.rng.shuffle(sids)) {
        const s = ctx.sentById.get(sid)!;
        if (wordCount(s.text) < 8 || wordCount(s.text) > 45) continue;
        let masked = s.text;
        for (const a of [t.term, ...t.aliases]) masked = maskTerm(masked, a);
        if (!masked.includes('_____') || (masked.match(/_____/g) || []).length > 2) continue;
        if (wordCount(masked.replace(/_____/g, '')) < 6) continue;
        const pool = ctx.pool.filter((c) => c.kind !== 'person' && !containsTerm(s.text, c.term));
        const d = pickConcepts(ctx, t, pool, ctx.mcqOptions - 1, sameKind(t));
        if (!d) continue;
        const src = sourceRef(ctx, [sid]);
        const options = [opt(display(t.term), true, `Correct. The source sentence reads: “${s.text}”`, t.id), ...d.picked.map((c) => opt(display(c.term), false, `Incorrect. ${defRationale(ctx, c)}`, c.id))];
        ctx.usedSentences.add(sid);
        markUsed(ctx, t.id);
        return {
          format: 'mcq', approach: this.id, approachLabel: this.label, bloom: sid === t.definitionSentenceId ? 'remember' : 'understand',
          stem: `Which term best completes the statement? “${neutralizeArticles(masked)}”`, options, answer: options[0].text,
          explanation: `The completed statement in the source is: “${s.text}” (${citeShort(src)}).`, conceptTested: t.term, background: background(ctx, t, [sid]), basis: 'direct',
          sources: [src], conceptIds: [t.id, ...d.picked.map((c) => c.id)], points: 1,
          features: feats({ distractorSim: d.meanSim, nearNeighbor: d.near, concepts: 1 + d.picked.length }),
        };
      }
    }
    return null;
  },
};

const mcqExample: Generator = {
  id: 'mcq.example', label: 'Application to an example', format: 'mcq', blooms: ['apply'],
  run(ctx) {
    for (const f of chooseTargets(ctx, ctx.facts.filter((f) => f.kind === 'example' && !ctx.usedFacts.has(f.id)), (f) => f.id)) {
      const t = ctx.pool.find((c) => c.key === termKey(f.term!));
      if (!t) continue;
      let text = f.text!;
      for (const a of [t.term, ...t.aliases]) text = maskTerm(text, a, 'this phenomenon');
      text = text.replace(/\b(is showing|is displaying|illustrates|demonstrates) this pattern\b/i, 'is observed');
      const pool = ctx.pool.filter((c) => c.kind !== 'person' && c.definition);
      const d = pickConcepts(ctx, t, pool, ctx.mcqOptions - 1, sameKind(t));
      if (!d) continue;
      const src = sourceRef(ctx, f.sentenceIds);
      const defSrc = t.definitionSentenceId ? sourceRef(ctx, [t.definitionSentenceId]) : null;
      const sd = t.definition ? splitDefinition(t.definition) : null;
      const cat = sd && d.picked.every((c) => c.definition && splitDefinition(c.definition)?.category === sd.category) ? sd.category : 'concept';
      const options = [opt(display(t.term), true, `Correct. The source presents this case as an example of ${t.term}${t.definition ? `, which is ${defText(t)}` : ''}.`, t.id), ...d.picked.map((c) => opt(display(c.term), false, `Incorrect. ${defRationale(ctx, c)} That does not fit the case described.`, c.id))];
      markUsed(ctx, f.id, t.id);
      ctx.usedFacts.add(f.id);
      return {
        format: 'mcq', approach: this.id, approachLabel: this.label, bloom: 'apply',
        stem: `Consider the following case: ${ensurePeriod(capFirst(text))} Which ${cat} is best illustrated?`, options, answer: options[0].text,
        explanation: `The source uses this case to illustrate ${t.term}${t.definition ? ` (${defText(t)})` : ''}. Matching the case to the defining feature — rather than surface details — identifies the answer.`,
        conceptTested: t.term, background: background(ctx, t, f.sentenceIds), basis: 'direct', sources: defSrc ? [src, defSrc] : [src], conceptIds: [t.id, ...d.picked.map((c) => c.id)], points: 1,
        features: feats({ distractorSim: d.meanSim, nearNeighbor: d.near, concepts: 1 + d.picked.length, inference: true, verbatim: false }),
      };
    }
    return null;
  },
};

const mcqScenario: Generator = {
  id: 'mcq.scenario', label: 'Situational', format: 'mcq', blooms: ['apply', 'analyze'],
  run(ctx) {
    const cands = definitionConcepts(ctx).filter((c) => splitDefinition(c.definition!));
    for (const t of chooseTargets(ctx, cands, (c) => c.id)) {
      const sd = splitDefinition(t.definition!)!;
      const siblings = ctx.pool.filter((c) => c.definition && splitDefinition(c.definition)?.category === sd.category);
      const pool = siblings.length >= ctx.mcqOptions ? siblings : definitionConcepts(ctx, ctx.pool);
      const d = pickConcepts(ctx, t, pool, ctx.mcqOptions - 1, sameKind(t));
      if (!d) continue;
      let clause = sd.clause;
      for (const a of [t.term, ...t.aliases]) clause = maskTerm(clause, a, 'it');
      const subj = /^(a|the) (person|client|individual|counselor|therapist|patient|student|child)\b/i.test(clause);
      const lead = ctx.rng.pick(subj ? [`Consider this situation: ${clause}.`, `In a real case, ${clause}.`] : [`Consider a situation in which ${clause}.`, `Suppose that ${clause}.`]);
      const src = sourceRef(ctx, [t.definitionSentenceId!]);
      const catWord = siblings.length >= ctx.mcqOptions ? sd.category : 'concept';
      const options = [opt(display(t.term), true, `Correct. ${defRationale(ctx, t)} The situation reproduces that defining feature.`, t.id), ...d.picked.map((c) => opt(display(c.term), false, `Incorrect. ${defRationale(ctx, c)}`, c.id))];
      markUsed(ctx, t.id);
      return {
        format: 'mcq', approach: this.id, approachLabel: this.label, bloom: ctx.level >= 4 ? 'analyze' : 'apply', stem: ctx.bloom === 'analyze' ? `${lead} Which ${catWord} best accounts for this, and not merely resembles it?` : `${lead} Which ${catWord} is at work here?`, options, answer: options[0].text,
        explanation: `The situation matches the defining feature of ${t.term}: ${defText(t)}. ${siblings.length >= ctx.mcqOptions ? `All options are ${sd.category}s, so the item requires discriminating among them by their defining process.` : ''}`,
        conceptTested: t.term, background: background(ctx, t), basis: 'inference', sources: [src], conceptIds: [t.id, ...d.picked.map((c) => c.id)], points: 1,
        features: feats({ distractorSim: d.meanSim, nearNeighbor: d.near, concepts: 1 + d.picked.length, inference: true, verbatim: false, notes: siblings.length >= ctx.mcqOptions ? [`All alternatives belong to the same category (${sd.category})`] : [] }),
      };
    }
    return null;
  },
};

const mcqComparative: Generator = {
  id: 'mcq.compare', label: 'Comparative differentiation', format: 'mcq', blooms: ['analyze'],
  run(ctx) {
    const cands = definitionConcepts(ctx).filter((c) => wordCount(c.definition!) <= 26);
    for (const x of chooseTargets(ctx, cands, (c) => c.id)) {
      const xc = splitDefinition(x.definition!)?.category;
      const pool = definitionConcepts(ctx, ctx.pool).filter((c) => wordCount(c.definition!) <= 26 && !mentionOther(c, x) && !mentionOther(x, c));
      // the compared concept must be genuinely related (same category or clearly similar meaning)
      const related = pool.filter((c) => (xc && splitDefinition(c.definition!)?.category === xc) || conceptSim(ctx, x, c) >= 0.15);
      if (!related.length) continue;
      const y0 = pickConcepts(ctx, x, related, 1, sameKind(x));
      if (!y0) continue;
      const z0 = pickConcepts(ctx, x, pool.filter((c) => c.id !== y0.picked[0].id), 1, sameKind(x));
      if (!z0) continue;
      const d = { picked: [y0.picked[0], z0.picked[0]], meanSim: (y0.meanSim + z0.meanSim) / 2, near: y0.near };
      if (!d) continue;
      const [y, z] = d.picked;
      const sx = splitDefinition(x.definition!), sy = splitDefinition(y.definition!), sz = splitDefinition(z.definition!);
      const clauseForm = sx && sy && sz && sx.category === sy.category;
      const desc = (c: Concept, s: ReturnType<typeof splitDefinition>) => (clauseForm && s ? `${s.link === 'in which' || s.link === 'wherein' ? '' : `${s.link} `}${s.clause}` : defText(c));
      const fmt = (a: Concept, da: string, b: Concept, db: string) => (clauseForm ? `In ${a.term}, ${da}; in ${b.term}, ${db}` : `${display(a.term)} is ${da}, whereas ${b.term} is ${db}`);
      const DX = desc(x, sx), DY = desc(y, sy), DZ = desc(z, sz);
      const variants = [
        { t: fmt(x, DY, y, DX), why: `The descriptions are reversed: ${defRationale(ctx, x)} ${defRationale(ctx, y)}` },
        { t: fmt(x, DZ, y, DY), why: `The description given for ${x.term} actually belongs to ${z.term}. ${defRationale(ctx, z)}` },
        { t: fmt(x, DX, y, DZ), why: `The description given for ${y.term} actually belongs to ${z.term}. ${defRationale(ctx, z)}` },
        { t: fmt(x, DZ, y, DX), why: `Both descriptions are misassigned. ${defRationale(ctx, x)}` },
      ];
      const src = [sourceRef(ctx, [x.definitionSentenceId!]), sourceRef(ctx, [y.definitionSentenceId!])];
      const options = [opt(fmt(x, DX, y, DY), true, `Correct. ${defRationale(ctx, x)} ${defRationale(ctx, y)}`, x.id), ...ctx.rng.shuffle(variants).slice(0, ctx.mcqOptions - 1).map((v) => opt(v.t, false, `Incorrect. ${v.why}`))];
      markUsed(ctx, x.id, y.id);
      return {
        format: 'mcq', approach: this.id, approachLabel: this.label, bloom: 'analyze', stem: ctx.rng.pick([`What is the key difference between ${x.term} and ${y.term}?`, `Which statement correctly distinguishes ${x.term} from ${y.term}?`]), options, answer: options[0].text,
        explanation: `${display(x.term)}: ${defText(x)}. ${display(y.term)}: ${defText(y)}. Distractors either reverse these descriptions or substitute the description of ${z.term}.`,
        conceptTested: `${x.term} vs. ${y.term}`, background: [background(ctx, x), background(ctx, y)].filter(Boolean).join(' '), basis: 'direct', sources: src, conceptIds: [x.id, y.id, z.id], points: 1,
        features: feats({ distractorSim: d.meanSim, nearNeighbor: d.near, concepts: 3, chapters: chapters([x, y, z]), notes: ['Requires holding two definitions simultaneously'] }),
      };
    }
    return null;
  },
};

/** Falsify a definitional statement by assigning one concept's definition to a near neighbor. */
function falseStatement(ctx: GenContext, t: Concept, exclude: Set<string>): { text: string; why: string; swap: Concept } | null {
  const pool = definitionConcepts(ctx, ctx.pool).filter((c) => !exclude.has(c.id) && !mentionOther(c, t) && !mentionOther(t, c));
  const d = pickConcepts(ctx, t, pool, 1, sameKind(t));
  if (!d) return null;
  const swap = d.picked[0];
  return {
    text: `${display(swap.term)} is ${defText(t)}.`,
    why: `False. That description defines ${t.term}, not ${swap.term}. ${defRationale(ctx, swap)}`,
    swap,
  };
}
function trueStatement(ctx: GenContext, c: Concept) {
  return `${display(c.term)} is ${defText(c)}.`;
}
function comboLabel(idx: number[]): string {
  const r = idx.map((i) => ROMAN[i]);
  if (r.length === 1) return `${r[0]} only`;
  return `${r.slice(0, -1).join(', ')}${r.length > 2 ? ',' : ''} and ${r[r.length - 1]}${r.length === 1 ? '' : ' only'}`;
}

const mcqStatements: Generator = {
  id: 'mcq.statements', label: 'Statement combination', format: 'mcq', blooms: ['analyze', 'evaluate'],
  run(ctx) {
    const n = ctx.level >= 5 ? 4 : 3;
    const cands = definitionConcepts(ctx).filter((c) => wordCount(c.definition!) <= 30);
    if (cands.length < n) return null;
    for (const anchor of chooseTargets(ctx, cands, (c) => c.id).slice(0, 12)) {
      // companions: same chapter for L≤4, spread across chapters for L≥5
      const rest = cands.filter((c) => c.id !== anchor.id && !overlapKeys(c, anchor));
      const ordered = ctx.level >= 5 ? ctx.rng.shuffle(rest).sort((a, b) => Number(a.nodeIds[0] === anchor.nodeIds[0]) - Number(b.nodeIds[0] === anchor.nodeIds[0])) : ctx.rng.shuffle(rest).sort((a, b) => conceptSim(ctx, anchor, b) - conceptSim(ctx, anchor, a));
      const chosen = [anchor, ...ordered.slice(0, n - 1)];
      if (chosen.length < n) continue;
      const nTrue = 1 + ctx.rng.int(n - 1); // 1..n-1 true; at least one false
      const truthIdx = new Set(ctx.rng.shuffle([...Array(n).keys()]).slice(0, nTrue));
      const used = new Set(chosen.map((c) => c.id));
      const stmts: { text: string; true: boolean; why: string }[] = [];
      let ok = true;
      chosen.forEach((c, i) => {
        if (truthIdx.has(i)) stmts.push({ text: trueStatement(ctx, c), true: true, why: `True. ${defRationale(ctx, c)}` });
        else {
          const f = falseStatement(ctx, c, used);
          if (!f) ok = false;
          else {
            used.add(f.swap.id);
            stmts.push({ text: f.text, true: false, why: f.why });
          }
        }
      });
      if (!ok) continue;
      const correctIdx = [...truthIdx].sort();
      // distractor combinations
      const all: number[][] = [];
      for (let mask = 1; mask < 1 << n; mask++) all.push([...Array(n).keys()].filter((i) => mask & (1 << i)));
      const key = correctIdx.join();
      const others = ctx.rng.shuffle(all.filter((c) => c.join() !== key)).sort((a, b) => Math.abs(a.length - correctIdx.length) - Math.abs(b.length - correctIdx.length));
      const pickedCombos = others.slice(0, ctx.mcqOptions - 1);
      const label = (c: number[]) => (c.length === n ? `${ROMAN.slice(0, n - 1).join(', ')}, and ${ROMAN[n - 1]}` : comboLabel(c));
      const options = [
        opt(label(correctIdx), true, `Correct. ${stmts.map((s, i) => `${ROMAN[i]}: ${s.true ? 'true' : 'false'}`).join('; ')}.`),
        ...pickedCombos.map((c) => {
          const wrong = c.filter((i) => !truthIdx.has(i)).map((i) => ROMAN[i]);
          const missing = correctIdx.filter((i) => !c.includes(i)).map((i) => ROMAN[i]);
          return opt(label(c), false, `Incorrect.${wrong.length ? ` Includes false statement(s) ${wrong.join(', ')}.` : ''}${missing.length ? ` Omits true statement(s) ${missing.join(', ')}.` : ''}`);
        }),
      ];
      const srcs = chosen.map((c) => sourceRef(ctx, [c.definitionSentenceId!]));
      markUsed(ctx, ...chosen.map((c) => c.id));
      return {
        format: 'mcq', approach: this.id, approachLabel: this.label, bloom: ctx.level >= 5 ? 'evaluate' : 'analyze',
        stem: `Consider the following statements:\n${stmts.map((s, i) => `${ROMAN[i]}. ${s.text}`).join('\n')}\nWhich of these statements is/are correct?`,
        options, answer: options[0].text, explanation: stmts.map((s, i) => `${ROMAN[i]}. ${s.why}`).join('\n'),
        conceptTested: chosen.map((c) => c.term).join('; '), background: '', basis: 'direct', sources: srcs, conceptIds: [...used], points: 1,
        features: feats({ statements: n, concepts: used.size, chapters: chapters(chosen), nearNeighbor: ctx.level >= 5, notes: ['Each statement must be judged independently; false statements reassign a definition to a closely related concept'] }),
      };
    }
    return null;
  },
};

const AR_OPTIONS = [
  'Both A and R are true, and R is the correct explanation of A',
  'Both A and R are true, but R is not the correct explanation of A',
  'A is true, but R is false',
  'A is false, but R is true',
  'Both A and R are false',
];

/** Replace one concept term in a statement with a close neighbor to make it false. */
function falsifyText(ctx: GenContext, text: string): { text: string; why: string } | null {
  const present = ctx.pool.filter((c) => c.kind !== 'person' && c.definition && wordCount(c.term) <= 5 && containsTerm(text, c.term)).sort((a, b) => b.term.length - a.term.length);
  for (const c of present) {
    const d = pickConcepts(ctx, c, definitionConcepts(ctx, ctx.pool).filter((x) => !containsTerm(text, x.term)), 1, sameKind(c));
    if (!d) continue;
    const swap = d.picked[0];
    const t2 = text.replace(termRegex(c.term, 'i'), swap.term);
    if (t2 === text) continue;
    return { text: t2, why: `The source attributes this to ${c.term}, not ${swap.term}.` };
  }
  return null;
}

const mcqAssertionReason: Generator = {
  id: 'mcq.assertion-reason', label: 'Assertion and reasoning', format: 'mcq', blooms: ['evaluate', 'analyze'],
  run(ctx) {
    for (const f of chooseTargets(ctx, ctx.facts.filter((f) => f.kind === 'causal' && wordCount(f.assertion!) <= 35 && wordCount(f.reason!) <= 35), (f) => f.id)) {
      const A0 = ensurePeriod(capFirst(f.assertion!));
      const R0 = ensurePeriod(capFirst(f.reason!));
      const variants: { a: string; r: string; key: number; why: string }[] = [{ a: A0, r: R0, key: 0, why: 'The source states A and gives R as its reason.' }];
      // key 1: a true, topically related statement that is NOT the reason the source gives
      const s0 = ctx.sentById.get(f.sentenceIds[0])!;
      const related = definitionConcepts(ctx, ctx.pool)
        .filter((c) => !containsTerm(f.reason!, c.term) && c.definitionSentenceId !== s0.id)
        .map((c) => ({ c, sim: textSim(ctx, f.assertion! + ' ' + f.reason!, c.term + ' ' + c.definition!) + (c.nodeIds[0] === s0.nodeIds[0] ? 0.15 : 0) }))
        .sort((a, b) => b.sim - a.sim);
      const pickRel = related.slice(0, ctx.level >= 4 ? 2 : 6);
      if (pickRel.length) {
        const u = ctx.rng.pick(pickRel).c;
        variants.push({ a: A0, r: trueStatement(ctx, u), key: 1, why: `R is true (${defRationale(ctx, u)}), but it is not the explanation the source gives for A. The source explains A as follows: ${R0}` });
      }
      // key 2: R false — a related definition reassigned to a near neighbor
      if (pickRel.length) {
        const fsr = falseStatement(ctx, pickRel[0].c, new Set());
        if (fsr) variants.push({ a: A0, r: fsr.text, key: 2, why: `A is stated in the source. R is false: ${fsr.why}` });
      }
      // key 3: A false — only when A is itself a definitional statement that can be cleanly reassigned
      const aConcept = definitionConcepts(ctx, ctx.pool).find((c) => c.definitionSentenceId === s0.id);
      let fsa: { text: string; why: string } | null = null;
      if (aConcept && termRegex(aConcept.term, 'i').test(A0.slice(0, aConcept.term.length + 6))) {
        const sw = falseStatement(ctx, aConcept, new Set());
        if (sw) fsa = { text: A0.replace(termRegex(aConcept.term, 'i'), display(sw.swap.term)), why: `The source states this about ${aConcept.term}, not ${sw.swap.term}. ${defRationale(ctx, sw.swap)}` };
      }
      if (fsa) variants.push({ a: fsa.text, r: R0, key: 3, why: `A is false: ${fsa.why} R is true as stated in the source.` });
      if (fsa && ctx.mcqOptions === 5 && pickRel.length) {
        const fsr2 = falseStatement(ctx, pickRel[0].c, new Set());
        if (fsr2) variants.push({ a: fsa.text, r: fsr2.text, key: 4, why: `Both are false. ${fsa.why} ${fsr2.why}` });
      }
      const pool = variants;
      const v = ctx.rng.pick(ctx.level <= 2 ? variants.filter((x) => x.key <= 1) : pool);
      const src = sourceRef(ctx, f.sentenceIds);
      const options = AR_OPTIONS.slice(0, ctx.mcqOptions).map((t, i) =>
        opt(t, i === v.key, i === v.key ? `Correct. ${v.why}` : `Incorrect. ${v.why}`),
      );
      markUsed(ctx, f.id);
      return {
        format: 'mcq', approach: this.id, approachLabel: this.label, bloom: 'evaluate',
        stem: `Assertion (A): ${v.a}\nReason (R): ${v.r}\nChoose the correct evaluation of A and R.`, options, answer: options[v.key].text, explanation: `${v.why} Source: “${src.passage}” (${citeShort(src)}).`,
        conceptTested: stripEndPunct(f.assertion!).slice(0, 80), background: src.passage, basis: v.key === 0 ? 'direct' : 'inference', sources: [src], conceptIds: [], points: 1,
        features: feats({ statements: 2, inference: v.key !== 0, verbatim: v.key === 0, notes: ['Requires evaluating both truth and causal relevance'] }),
      };
    }
    return null;
  },
};

const mcqExcept: Generator = {
  id: 'mcq.except', label: 'Negative stem (EXCEPT)', format: 'mcq', blooms: ['evaluate', 'analyze'],
  run(ctx) {
    // group definitional concepts by chapter (L≤4) or across the scope (L≥5)
    const cands = definitionConcepts(ctx).filter((c) => wordCount(c.definition!) <= 30);
    const groups = new Map<string, Concept[]>();
    for (const c of cands) {
      const k = ctx.level >= 5 ? 'all' : c.nodeIds[0];
      (groups.get(k) || groups.set(k, []).get(k)!).push(c);
    }
    for (const [k, g] of ctx.rng.shuffle([...groups])) {
      if (g.length < ctx.mcqOptions) continue;
      const chosen = chooseTargets(ctx, g, (c) => c.id).slice(0, ctx.mcqOptions);
      const falseOne = chosen[0];
      const f = falseStatement(ctx, falseOne, new Set(chosen.map((c) => c.id)));
      if (!f) continue;
      const trues = chosen.slice(1);
      const d0 = ctx.docs.get(falseOne.docId)!;
      const cats = chosen.map((c) => splitDefinition(c.definition!)?.category);
      const shared = cats[0] && cats.every((c) => c === cats[0]) ? `${cats[0]}s` : '';
      void d0;
      const options = [opt(f.text, true, `Correct — this is the inaccurate statement. ${f.why}`, f.swap.id), ...trues.map((c) => opt(trueStatement(ctx, c), false, `Incorrect — this statement is accurate. ${defRationale(ctx, c)}`, c.id))];
      markUsed(ctx, ...chosen.map((c) => c.id));
      return {
        format: 'mcq', approach: this.id, approachLabel: this.label, bloom: ctx.level >= 4 ? 'evaluate' : 'analyze',
        stem: shared ? `All of the following statements about ${shared} are accurate EXCEPT:` : ctx.rng.pick(['All of the following statements are accurate EXCEPT:', 'Which of the following statements is INCORRECT?']), options, answer: options[0].text,
        explanation: `${f.why} The other statements reproduce the source's definitions accurately.`, conceptTested: chosen.map((c) => c.term).join('; '), background: '', basis: 'direct',
        sources: [sourceRef(ctx, [falseOne.definitionSentenceId!]), ...trues.map((c) => sourceRef(ctx, [c.definitionSentenceId!]))], conceptIds: [...chosen.map((c) => c.id), f.swap.id], points: 1,
        features: feats({ negative: true, statements: chosen.length, concepts: chosen.length + 1, chapters: chapters(chosen), nearNeighbor: ctx.level >= 5, notes: ['The exception assigns a definition to a closely related concept'] }),
      };
    }
    return null;
  },
};

const mcqPairing: Generator = {
  id: 'mcq.pairing', label: 'Integrative pairing', format: 'mcq', blooms: ['analyze', 'understand'],
  run(ctx) {
    const k = ctx.mcqOptions;
    // theorist–work pairing when enough persons with works exist
    const persons = ctx.pool.filter((c) => c.kind === 'person' && c.works.length);
    if (ctx.usedFacts.has('pairing')) return null; // one theorist-pairing item per quiz is enough
    if (persons.length >= k) {
      const scoped = persons.filter((p) => ctx.concepts.some((c) => c.id === p.id));
      for (const p of chooseTargets(ctx, scoped.length ? scoped : persons, (c) => c.id)) {
        const others = ctx.rng.shuffle(persons.filter((q) => q.id !== p.id));
        if (others.length < k - 1) continue;
        const wrong: Option[] = [];
        for (let i = 0; i < others.length && wrong.length < k - 1; i++) {
          const q = others[i];
          const w = others[(i + 1) % others.length].works[0];
          if (!w || q.works.some((x) => normAnswer(x) === normAnswer(w))) continue;
          wrong.push(opt(`${q.term} — ${w}`, false, `Incorrect. ${q.term} is associated with ${joinList(q.works.slice(0, 2))}; ${w} is attributed to another theorist in the source.`, q.id));
        }
        if (wrong.length < k - 1) continue;
        const work = ctx.rng.pick(p.works);
        const f = ctx.allFacts.find((x) => x.kind === 'attribution' && x.work === work);
        const src = f ? sourceRef(ctx, f.sentenceIds) : sourceRef(ctx, p.mentionSentenceIds.slice(0, 1));
        markUsed(ctx, p.id);
        ctx.usedFacts.add('pairing');
        const options = [opt(`${p.term} — ${work}`, true, `Correct. ${src.passage}`, p.id), ...wrong];
        return {
          format: 'mcq', approach: this.id, approachLabel: 'Theorist–theory pairing', bloom: 'understand', stem: 'Which theorist–contribution pairing is correct?', options, answer: options[0].text,
          explanation: `${p.term} is credited with ${work} (${citeShort(src)}). The other pairings mismatch theorists and contributions documented in the source.`,
          conceptTested: `${p.term} — ${work}`, background: background(ctx, p), basis: 'direct', sources: [src], conceptIds: [p.id], points: 1,
          features: feats({ concepts: k * 2 - 1, chapters: chapters(persons.slice(0, k)) }),
        };
      }
    }
    return null;
  },
};

// ─────────────────────────── Identification ───────────────────────────
function alternativesFor(c: Concept): string[] {
  const alts = new Set<string>(c.aliases);
  const noParen = c.term.replace(/\s*\([^)]*\)/g, '').trim();
  if (noParen !== c.term) alts.add(noParen);
  if (c.kind === 'person') alts.add(c.term.split(/\s+/).pop()!);
  return [...alts].filter((a) => normAnswer(a) !== normAnswer(c.term));
}

const idTerm: Generator = {
  id: 'id.term', label: 'Identify the term', format: 'identification', blooms: ['remember', 'understand'],
  run(ctx) {
    for (const t of chooseTargets(ctx, definitionConcepts(ctx), (c) => c.id)) {
      const src = sourceRef(ctx, [t.definitionSentenceId!]);
      const sd = splitDefinition(t.definition!);
      const kindWord = t.kind === 'theory' ? 'approach or theory' : sd ? sd.category : 'term';
      markUsed(ctx, t.id);
      return {
        format: 'identification', approach: this.id, approachLabel: this.label, bloom: 'remember',
        stem: ctx.bloom === 'understand' ? `Name the ${kindWord} that matches this description: ${ensurePeriod(capFirst(defText(t)))}` : `Identify the ${kindWord}: ${ensurePeriod(capFirst(defText(t)))}`,
        answer: display(t.term), alternatives: alternativesFor(t), explanation: `${defRationale(ctx, t)}`, conceptTested: t.term, background: background(ctx, t), basis: 'direct', sources: [src], conceptIds: [t.id], points: 1,
        features: feats({}),
      };
    }
    return null;
  },
};

const idPerson: Generator = {
  id: 'id.person', label: 'Identify the theorist', format: 'identification', blooms: ['remember', 'understand'],
  run(ctx) {
    for (const f of chooseTargets(ctx, ctx.facts.filter((f) => f.kind === 'attribution'), (f) => f.id)) {
      const p = personFor(ctx, f.person!);
      if (!p) continue;
      const src = sourceRef(ctx, f.sentenceIds);
      const claim = f.verb === 'claim';
      markUsed(ctx, f.id);
      return {
        format: 'identification', approach: this.id, approachLabel: this.label, bloom: claim ? 'understand' : 'remember',
        stem: claim ? `Identify the theorist who argued that ${lowerFirst(stripEndPunct(f.work!))}.` : `Identify the theorist who ${verbPhrase(f.verb!)} ${f.work}.`,
        answer: p.term, alternatives: alternativesFor(p), explanation: `${src.passage} (${citeShort(src)})`, conceptTested: `${p.term} — ${f.work}`, background: background(ctx, p, f.sentenceIds), basis: 'direct',
        sources: [src], conceptIds: [p.id], points: 1, features: feats({}),
      };
    }
    return null;
  },
};

const idEnumeration: Generator = {
  id: 'id.enumeration', label: 'Identify the classification', format: 'identification', blooms: ['understand'],
  run(ctx) {
    for (const f of chooseTargets(ctx, enumFacts(ctx, 2).filter((f) => wordCount(f.subject!) <= 6), (f) => f.id)) {
      const src = sourceRef(ctx, f.sentenceIds);
      markUsed(ctx, f.id);
      return {
        format: 'identification', approach: this.id, approachLabel: this.label, bloom: 'understand',
        stem: f.head === 'components' ? `${capFirst(joinList(f.items!))} together make up what?` : `${capFirst(joinList(f.items!))} are the ${f.head} of what?`, answer: display(f.subject!), alternatives: [], explanation: `${src.passage} (${citeShort(src)})`,
        conceptTested: `${f.head} of ${f.subject}`, background: '', basis: 'direct', sources: [src], conceptIds: [], points: 1, features: feats({ concepts: f.items!.length }),
      };
    }
    return null;
  },
};

const idApplied: Generator = {
  id: 'id.applied', label: 'Identify the concept in a case', format: 'identification', blooms: ['apply'],
  run(ctx) {
    for (const f of chooseTargets(ctx, ctx.facts.filter((f) => f.kind === 'example' && !ctx.usedFacts.has(f.id)), (f) => f.id)) {
      const t = ctx.pool.find((c) => c.key === termKey(f.term!));
      if (!t) continue;
      let text = f.text!;
      for (const a of [t.term, ...t.aliases]) text = maskTerm(text, a, 'this phenomenon');
      const src = sourceRef(ctx, f.sentenceIds);
      markUsed(ctx, f.id, t.id);
      ctx.usedFacts.add(f.id);
      return {
        format: 'identification', approach: this.id, approachLabel: this.label, bloom: 'apply', stem: `Identify the concept illustrated by the following case: ${ensurePeriod(capFirst(text))}`,
        answer: display(t.term), alternatives: alternativesFor(t), explanation: `The source presents this case as an example of ${t.term}${t.definition ? ` — ${defText(t)}` : ''}.`,
        conceptTested: t.term, background: background(ctx, t, f.sentenceIds), basis: 'direct', sources: [src], conceptIds: [t.id], points: 1, features: feats({ inference: true, verbatim: false }),
      };
    }
    // fall back to the situational clause
    for (const t of chooseTargets(ctx, definitionConcepts(ctx).filter((c) => splitDefinition(c.definition!)), (c) => c.id)) {
      const sd = splitDefinition(t.definition!)!;
      let clause = sd.clause;
      for (const a of [t.term, ...t.aliases]) clause = maskTerm(clause, a, 'it');
      markUsed(ctx, t.id);
      return {
        format: 'identification', approach: this.id, approachLabel: this.label, bloom: 'apply', stem: `Consider a situation in which ${stripEndPunct(clause)}. Name the ${sd.category} at work.`,
        answer: display(t.term), alternatives: alternativesFor(t), explanation: defRationale(ctx, t), conceptTested: t.term, background: background(ctx, t), basis: 'inference',
        sources: [sourceRef(ctx, [t.definitionSentenceId!])], conceptIds: [t.id], points: 1, features: feats({ inference: true, verbatim: false }),
      };
    }
    return null;
  },
};

// ─────────────────────────── Fill-in-the-blanks ───────────────────────────
const fibSentence: Generator = {
  id: 'fib.sentence', label: 'Key-term recall', format: 'fib', blooms: ['remember', 'understand'],
  run(ctx) {
    const levelWant = ctx.blanks > 0 ? ctx.blanks : ctx.level <= 2 ? 1 : ctx.level <= 4 ? 2 : 3;
    // only key terms are ever blanked: defined concepts above the importance floor
    const pool = ctx.pool.filter((c) => c.kind !== 'person' && wordCount(c.term) <= 5 && c.definition && c.salience >= ctx.minImportance);
    const defIds = new Set(ctx.concepts.map((c) => c.definitionSentenceId).filter(Boolean) as string[]);
    const defOwner = new Map(pool.filter((c) => c.definitionSentenceId).map((c) => [c.definitionSentenceId!, c.id]));
    const conceptSpans = (text: string) => {
      const spans: { start: number; end: number; text: string; c?: Concept; score: number }[] = [];
      for (const c of pool) {
        for (const name of [c.term, ...c.aliases]) {
          const m = termRegex(name, 'i').exec(text);
          if (m) spans.push({ start: m.index, end: m.index + m[0].length, text: m[0], c, score: c.salience + (c.definition ? 1 : 0) + m[0].length / 30 });
        }
      }
      return spans;
    };
    const candidates = ctx.rng
      .shuffle(ctx.sentences.filter((s) => !ctx.usedSentences.has(s.id) && wordCount(s.text) >= 8 && wordCount(s.text) <= 50 && s.blockKind !== 'table'))
      .filter((s) => defOwner.has(s.id)) // definitional sentences only: the blank is always the key term being defined
      .map((s) => ({ s, spans: conceptSpans(s.text) }))
      .filter((x) => x.spans.some((sp) => sp.c?.id === defOwner.get(x.s.id)));
    // low levels: definitional sentences; high levels: sentences linking several concepts
    candidates.sort((a, b) => (ctx.level <= 2 ? Number(defIds.has(b.s.id)) - Number(defIds.has(a.s.id)) : Math.min(b.spans.length, levelWant) - Math.min(a.spans.length, levelWant)));
    for (const { s, spans } of candidates) {
      const distinctConcepts = new Set(spans.map((x) => x.c!.id)).size;
      const want = ctx.blanks > 0 ? ctx.blanks : Math.max(1, Math.min(levelWant, distinctConcepts));
      const owner = defOwner.get(s.id);
      for (const sp of spans) if (sp.c?.id === owner) sp.score += 100; // the defined term is always blanked first
      spans.sort((a, b) => b.score - a.score || b.end - b.start - (a.end - a.start));
      const chosen: typeof spans = [];
      for (const sp of spans) {
        if (chosen.length >= want) break;
        if (chosen.some((c) => !(sp.end <= c.start || sp.start >= c.end))) continue;
        if (chosen.some((c) => normAnswer(c.text) === normAnswer(sp.text))) continue;
        chosen.push(sp);
      }
      if (!chosen.length) continue;
      if (!chosen.some((c) => c.c)) continue; // at least one genuine concept
      const blankedChars = chosen.reduce((a, c) => a + c.end - c.start, 0);
      if (blankedChars > s.text.length * 0.45) continue;
      chosen.sort((a, b) => a.start - b.start);
      let stem = '';
      let pos = 0;
      chosen.forEach((c, i) => {
        stem += s.text.slice(pos, c.start) + (chosen.length > 1 ? `_____ (${i + 1})` : '_____');
        pos = c.end;
      });
      stem += s.text.slice(pos);
      // remaining occurrences of a blanked term would reveal it
      if (chosen.some((c) => [c.text, ...(c.c ? [c.c.term, ...c.c.aliases] : [])].some((n) => n.length > 1 && termRegex(n, 'i').test(stem)))) continue;
      const src = sourceRef(ctx, [s.id]);
      ctx.usedSentences.add(s.id);
      chosen.forEach((c) => c.c && markUsed(ctx, c.c.id));
      const blanks = chosen.map((c) => ({ answer: c.text, alternatives: c.c ? alternativesFor(c.c).concat(normAnswer(c.c.term) !== normAnswer(c.text) ? [c.c.term] : []) : [] }));
      return {
        format: 'fib', approach: this.id, approachLabel: chosen.length > 1 ? 'Multi-blank recall' : this.label, bloom: defIds.has(s.id) ? 'remember' : 'understand',
        stem: neutralizeArticles(stem), answer: blanks.map((b) => b.answer).join(' | '), blanks, explanation: `Source statement: “${s.text}” (${citeShort(src)}).`,
        conceptTested: chosen.map((c) => c.c?.term || c.text).join('; '), background: chosen[0].c ? background(ctx, chosen[0].c, [s.id]) : '', basis: 'direct', sources: [src],
        conceptIds: chosen.map((c) => c.c?.id).filter(Boolean) as string[], points: chosen.length,
        features: feats({ concepts: chosen.length, notes: [`${chosen.length} blank(s)`] }),
      };
    }
    return null;
  },
};

// ─────────────────────────── Essay ───────────────────────────
function essentialFrom(ctx: GenContext, texts: string[], main: Concept[]): string[] {
  const set = new Set<string>(main.map((c) => c.term));
  const joined = texts.join(' ');
  for (const c of ctx.pool) if (c.kind !== 'person' && containsTerm(joined, c.term) && set.size < 7) set.add(c.term);
  return [...set];
}
function rubric(points: number, focus: string, essentials: string[], extra: string): RubricCriterion[] {
  const w = [0.4, 0.3, 0.2, 0.1];
  const pts = w.map((x) => Math.round(points * x));
  pts[0] += points - pts.reduce((a, b) => a + b, 0);
  return [
    { id: uid('r'), name: 'Conceptual accuracy', description: `Accurately represents ${focus} as presented in the source.`, points: pts[0] },
    { id: uid('r'), name: 'Essential concepts', description: `Uses and correctly explains: ${essentials.join(', ')}.`, points: pts[1] },
    { id: uid('r'), name: 'Depth of reasoning', description: extra, points: pts[2] },
    { id: uid('r'), name: 'Organization and clarity', description: 'Coherent structure, precise terminology, and a clear conclusion.', points: pts[3] },
  ];
}

const essayExplain: Generator = {
  id: 'essay.explain', label: 'Explanatory essay', format: 'essay', blooms: ['understand'],
  run(ctx) {
    for (const t of chooseTargets(ctx, ctx.concepts.filter((c) => c.kind !== 'person' && c.definition && c.mentionSentenceIds.length >= 2), (c) => c.id)) {
      const ids = [t.definitionSentenceId!, ...t.mentionSentenceIds.filter((id) => id !== t.definitionSentenceId).slice(0, 3)];
      const ex = ctx.facts.find((f) => f.kind === 'example' && termKey(f.term || '') === t.key);
      if (ex) ids.push(ex.sentenceIds[0]);
      const texts = ids.map((id) => ctx.sentById.get(id)?.text || '');
      const src = sourceRef(ctx, [t.definitionSentenceId!]);
      const ess = essentialFrom(ctx, texts, [t]);
      markUsed(ctx, t.id);
      return {
        format: 'essay', approach: this.id, approachLabel: this.label, bloom: 'understand',
        stem: `Explain ${t.term}: what it means, its key features${ex ? ', and an example of it in practice' : ', and why it matters'}.`,
        answer: texts.join(' '), modelAnswer: texts.join(' '), essentialConcepts: ess, rubric: rubric(ctx.essayPoints, t.term, ess, ex ? 'Provides an appropriate example that matches the defining features.' : 'Explains why the concept matters within the chapter.'),
        explanation: 'A complete answer states the source definition and elaborates with the supporting statements listed in the model response.', conceptTested: t.term, background: '', basis: 'direct',
        sources: ids.map((id) => sourceRef(ctx, [id])).slice(0, 3), conceptIds: [t.id], points: ctx.essayPoints, features: feats({ concepts: ess.length }),
      };
    }
    return null;
  },
};

const essayCompare: Generator = {
  id: 'essay.compare', label: 'Comparative essay', format: 'essay', blooms: ['analyze'],
  run(ctx) {
    const contrasts = ctx.facts.filter((f) => f.kind === 'contrast');
    for (const x of chooseTargets(ctx, definitionConcepts(ctx), (c) => c.id)) {
      const sxc = splitDefinition(x.definition!)?.category;
      const related = definitionConcepts(ctx, ctx.pool).filter((c) => c.id !== x.id && !overlapKeys(c, x) && (splitDefinition(c.definition!)?.category === sxc && !!sxc || conceptSim(ctx, x, c) >= 0.15));
      const d = pickConcepts(ctx, x, related, 1, sameKind(x));
      if (!d) continue;
      const y = d.picked[0];
      const sx = splitDefinition(x.definition!), sy = splitDefinition(y.definition!);
      const shared = sx && sy && sx.category === sy.category ? `Both are ${sx.category}s. ` : '';
      const ct = contrasts.find((f) => containsTerm(f.text || '', x.term) || containsTerm(f.text || '', y.term));
      const texts = [ctx.sentById.get(x.definitionSentenceId!)!.text, ctx.sentById.get(y.definitionSentenceId!)!.text, ...(ct ? [ct.text!] : [])];
      const ess = essentialFrom(ctx, texts, [x, y]);
      const model = `${shared}${display(x.term)} is ${defText(x)}. By contrast, ${y.term} is ${defText(y)}. ${ct ? ct.text : ''} The essential difference lies in ${sx && sy && shared ? `how each operates: in ${x.term}, ${sx.clause}; in ${y.term}, ${sy.clause}` : 'their defining features as stated above'}.`;
      markUsed(ctx, x.id, y.id);
      return {
        format: 'essay', approach: this.id, approachLabel: this.label, bloom: 'analyze', stem: `Compare and contrast ${x.term} and ${y.term}. Identify at least one similarity and explain the essential difference between them.`,
        answer: model, modelAnswer: model, essentialConcepts: ess, rubric: rubric(ctx.essayPoints, `${x.term} and ${y.term}`, ess, 'Identifies a genuine similarity and precisely articulates the essential difference.'),
        explanation: 'Look for accurate definitions of both concepts and an explicit statement of what distinguishes them.', conceptTested: `${x.term} vs. ${y.term}`, background: '', basis: 'inference',
        sources: [sourceRef(ctx, [x.definitionSentenceId!]), sourceRef(ctx, [y.definitionSentenceId!])], conceptIds: [x.id, y.id], points: ctx.essayPoints,
        features: feats({ distractorSim: d.meanSim, concepts: 2, chapters: chapters([x, y]), inference: true }),
      };
    }
    return null;
  },
};

const essayApply: Generator = {
  id: 'essay.apply', label: 'Application / case analysis', format: 'essay', blooms: ['apply'],
  run(ctx) {
    for (const f of chooseTargets(ctx, ctx.facts.filter((f) => f.kind === 'example' && !ctx.usedFacts.has(f.id)), (f) => f.id)) {
      const t = ctx.pool.find((c) => c.key === termKey(f.term!));
      if (!t) continue;
      let text = f.text!;
      for (const a of [t.term, ...t.aliases]) text = maskTerm(text, a, 'this phenomenon');
      const texts = [t.definitionSentenceId ? ctx.sentById.get(t.definitionSentenceId)!.text : '', ctx.sentById.get(f.sentenceIds[0])!.text].filter(Boolean);
      const ess = essentialFrom(ctx, texts, [t]);
      ctx.usedFacts.add(f.id);
      const model = `The case illustrates ${t.term}. ${t.definition ? `${display(t.term)} is ${defText(t)}. ` : ''}In the case, ${lowerFirst(stripEndPunct(f.text!))}, which displays this defining feature.`;
      markUsed(ctx, f.id, t.id);
      return {
        format: 'essay', approach: this.id, approachLabel: this.label, bloom: 'apply', stem: `Analyze the following case: ${ensurePeriod(capFirst(text))} Identify the concept it illustrates and explain, with reference to its defining features, why the case fits.`,
        answer: model, modelAnswer: model, essentialConcepts: ess, rubric: rubric(ctx.essayPoints, t.term, ess, 'Links specific details of the case to the defining features of the concept.'),
        explanation: 'Credit the correct identification and the explicit mapping between case details and the definition.', conceptTested: t.term, background: '', basis: 'inference',
        sources: [sourceRef(ctx, f.sentenceIds), ...(t.definitionSentenceId ? [sourceRef(ctx, [t.definitionSentenceId])] : [])], conceptIds: [t.id], points: ctx.essayPoints, features: feats({ inference: true }),
      };
    }
    return null;
  },
};

const essayEvaluate: Generator = {
  id: 'essay.evaluate', label: 'Critical evaluation', format: 'essay', blooms: ['evaluate'],
  run(ctx) {
    const facts = ctx.facts.filter((f) => f.kind === 'causal' || (f.kind === 'attribution' && f.verb === 'claim'));
    for (const f of chooseTargets(ctx, facts, (f) => f.id)) {
      const s = ctx.sentById.get(f.sentenceIds[0])!;
      const src = sourceRef(ctx, f.sentenceIds);
      const neighbors = (ctx.docSentences.get(s.docId) || []).filter((x) => x.nodeIds.join() === s.nodeIds.join() && x.id !== s.id).slice(0, 3);
      const ess = essentialFrom(ctx, [s.text, ...neighbors.map((n) => n.text)], []);
      const claim = f.kind === 'attribution' ? `${f.person} argued that ${lowerFirst(stripEndPunct(f.work!))}` : stripEndPunct(s.text);
      const model = `${capFirst(claim)}. ${f.kind === 'causal' ? `The source's reasoning is that ${lowerFirst(stripEndPunct(f.reason!))}. ` : ''}${neighbors.map((n) => n.text).join(' ')} A strong answer weighs this reasoning against the related concepts in ${src.section || src.chapter} and reaches a justified judgment.`;
      markUsed(ctx, f.id);
      return {
        format: 'essay', approach: this.id, approachLabel: this.label, bloom: 'evaluate',
        stem: `Evaluate this claim: “${capFirst(claim)}.” Is it justified? Give the reasoning behind it, its implications, and your own judgment with support.`,
        answer: model, modelAnswer: model, essentialConcepts: ess.length ? ess : [stripEndPunct(f.assertion || f.work || '').split(' ').slice(0, 4).join(' ')],
        rubric: rubric(ctx.essayPoints, 'the position and its rationale', ess.length ? ess : ['the stated rationale'], 'Weighs evidence and reasoning; reaches a defensible judgment grounded in the source.'),
        explanation: 'Credit accurate representation of the source rationale and a reasoned judgment.', conceptTested: claim.slice(0, 80), background: '', basis: 'inference', sources: [src], conceptIds: [], points: ctx.essayPoints,
        features: feats({ inference: true, concepts: ess.length || 1 }),
      };
    }
    return null;
  },
};

const essayEnumerate: Generator = {
  id: 'essay.enumerate', label: 'Structured discussion', format: 'essay', blooms: ['understand', 'analyze'],
  run(ctx) {
    for (const f of chooseTargets(ctx, enumFacts(ctx, 3), (f) => f.id)) {
      const parts = f.items!.map((it) => {
        const c = ctx.pool.find((x) => x.key === termKey(it));
        return c?.definition ? `${display(it)}: ${defText(c)}.` : `${display(it)}.`;
      });
      const model = `The ${f.head} of ${f.subject} are ${joinList(f.items!)}. ${parts.join(' ')}`;
      const src = sourceRef(ctx, f.sentenceIds);
      markUsed(ctx, f.id);
      return {
        format: 'essay', approach: this.id, approachLabel: this.label, bloom: 'understand', stem: `Discuss the ${f.items!.length} ${f.head} of ${f.subject}. Explain each and show how they relate to one another.`,
        answer: model, modelAnswer: model, essentialConcepts: f.items!, rubric: rubric(ctx.essayPoints, `the ${f.head} of ${f.subject}`, f.items!, 'Explains relationships among the elements, not only a list.'),
        explanation: 'Award credit for each element correctly named and explained.', conceptTested: `${f.head} of ${f.subject}`, background: '', basis: 'direct', sources: [src], conceptIds: [], points: ctx.essayPoints,
        features: feats({ concepts: f.items!.length }),
      };
    }
    return null;
  },
};



const essayCreate: Generator = {
  id: 'essay.create', label: 'Create an original example', format: 'essay', blooms: ['create'],
  run(ctx) {
    for (const t of chooseTargets(ctx, definitionConcepts(ctx), (c) => c.id)) {
      const sd = splitDefinition(t.definition!);
      const kind = sd ? sd.category : 'concept';
      const ess = [t.term];
      const src = sourceRef(ctx, [t.definitionSentenceId!]);
      const model = `A strong answer invents a new, realistic situation (not one taken from the material) in which ${t.term} clearly occurs. ${display(t.term)} is ${defText(t)}; the answer should point to the specific part of the situation that shows each defining feature, and briefly explain why a similar ${kind} would not fit as well.`;
      markUsed(ctx, t.id);
      return {
        format: 'essay', approach: this.id, approachLabel: this.label, bloom: 'create',
        stem: ctx.rng.pick([
          `Create your own original example of ${t.term}. Describe the situation, then explain how each part of it shows the defining features of this ${kind}.`,
          `Design a short, realistic scenario that illustrates ${t.term}. Then justify why your scenario shows ${t.term} rather than a similar ${kind}.`,
        ]),
        answer: model, modelAnswer: model, essentialConcepts: ess,
        rubric: rubric(ctx.essayPoints, t.term, ess, 'The example is original, realistic, and every defining feature is clearly mapped to it.'),
        explanation: 'Constructed response: score with the rubric. The defining features come from the material.', conceptTested: t.term, background: '', basis: 'inference',
        sources: [src], conceptIds: [t.id], points: ctx.essayPoints, features: feats({ inference: true, verbatim: false }),
      };
    }
    return null;
  },
};

export const GENERATORS: Generator[] = [
  mcqDefinition, mcqTermFromDef, mcqAttribution, mcqEnumMember, mcqEnumException, mcqEnumSequence, mcqCloze, mcqExample, mcqScenario, mcqComparative, mcqStatements,
  mcqAssertionReason, mcqExcept, mcqPairing, idTerm, idPerson, idEnumeration, idApplied, fibSentence, essayExplain, essayCompare, essayApply, essayEvaluate, essayEnumerate, essayCreate,
];

/** Level affinity: which generators characterize each difficulty (others remain allowed as fallbacks). */
export const LEVEL_AFFINITY: Record<number, string[]> = {
  1: ['mcq.definition', 'mcq.term', 'mcq.cloze', 'mcq.attribution', 'mcq.enum-member', 'id.term', 'id.person', 'fib.sentence', 'essay.explain', 'essay.enumerate'],
  2: ['mcq.definition', 'mcq.term', 'mcq.cloze', 'mcq.attribution', 'mcq.enum-member', 'mcq.enum-set', 'mcq.example', 'mcq.pairing', 'id.term', 'id.person', 'id.enumeration', 'fib.sentence', 'essay.explain', 'essay.enumerate', 'essay.compare'],
  3: ['mcq.scenario', 'mcq.example', 'mcq.compare', 'mcq.enum-except', 'mcq.enum-set', 'mcq.except', 'mcq.term', 'mcq.cloze', 'id.applied', 'id.enumeration', 'fib.sentence', 'essay.apply', 'essay.compare', 'essay.enumerate'],
  4: ['mcq.statements', 'mcq.assertion-reason', 'mcq.compare', 'mcq.scenario', 'mcq.except', 'mcq.pairing', 'mcq.enum-except', 'id.applied', 'fib.sentence', 'essay.compare', 'essay.evaluate', 'essay.apply'],
  5: ['mcq.statements', 'mcq.assertion-reason', 'mcq.except', 'mcq.compare', 'mcq.scenario', 'mcq.pairing', 'id.applied', 'fib.sentence', 'essay.evaluate', 'essay.compare'],
  6: ['mcq.statements', 'mcq.assertion-reason', 'mcq.except', 'mcq.compare', 'mcq.scenario', 'mcq.enum-except', 'id.applied', 'fib.sentence', 'essay.evaluate'],
};
