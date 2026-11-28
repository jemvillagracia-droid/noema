// Examination generation orchestrator: plans item slots (format × cognitive level × difficulty),
// runs generators, validates, de-duplicates against the bank and reports any shortfall honestly.
import { db, getSettings } from '../db';
import type { Bloom, Exam, ExamConfig, Level, QFormat, Question } from '../types';
import { BLOOMS } from '../types';
import { buildContext, type GenContext } from './context';
import { GENERATORS, LEVEL_AFFINITY, type Draft, type Generator } from './generators';
import { AUTO_BLOOM, BLOOM_INFO, FORMAT_BLOOMS, FORMAT_LABEL, LEVELS, nearestBloom } from './levels';
import { reviewQuestion } from './quality';
import { apportion, clamp, hashString, makeRng, uid, yieldUI } from '../lib/util';
import { normAnswer } from '../lib/nlp';

export interface Slot {
  format: QFormat;
  bloom: Bloom;
  requestedBloom: Bloom;
  level: Level;
}

export interface GenerationResult {
  questions: Question[];
  reused: Question[];
  notes: string[];
  shortfall: { format: QFormat; bloom: Bloom; level: Level; missing: number }[];
  scopeStats: { sentences: number; definitions: number; concepts: number; enumerations: number; examples: number; causal: number; attributions: number };
}

export function defaultConfig(): ExamConfig {
  return {
    title: 'Untitled Examination', scopes: [], topic: '', formats: { mcq: 20, fib: 0, identification: 0, essay: 0 }, mcqOptions: 4, blanksPerItem: 0, level: 2,
    bloomMode: 'auto', bloomSingle: 'remember', bloomCustom: {}, bloomCustomUnit: 'percent', reuseBank: false, shuffleQuestions: true, shuffleOptions: true,
    timeLimitMin: 0, passingScore: 75, maxAttempts: 0, showAnswerKey: 'after', showRationale: true, showSources: true, presentation: 'single', essayPoints: 10,
  };
}

function bloomCounts(cfg: ExamConfig, n: number, level: Level): Bloom[] {
  let weights: Partial<Record<Bloom, number>>;
  if (cfg.bloomMode === 'single') weights = { [cfg.bloomSingle]: 1 };
  else if (cfg.bloomMode === 'custom') weights = cfg.bloomCustom;
  else weights = AUTO_BLOOM[level];
  const keys = BLOOMS.filter((b) => (weights[b] || 0) > 0);
  if (!keys.length) return Array(n).fill('remember');
  let counts: number[];
  if (cfg.bloomMode === 'custom' && cfg.bloomCustomUnit === 'count') {
    const total = keys.reduce((a, b) => a + (weights[b] || 0), 0);
    counts = total === n ? keys.map((b) => weights[b] || 0) : apportion(n, keys.map((b) => weights[b] || 0));
  } else counts = apportion(n, keys.map((b) => weights[b] || 0));
  const out: Bloom[] = [];
  keys.forEach((b, i) => {
    for (let k = 0; k < counts[i]; k++) out.push(b);
  });
  return out;
}

export function planSlots(cfg: ExamConfig): Slot[] {
  const total = cfg.formats.mcq + cfg.formats.fib + cfg.formats.identification + cfg.formats.essay;
  // difficulty per item (single level, or a percentage mix)
  const levels: Level[] = [];
  const mix = cfg.levelMix && Object.values(cfg.levelMix).some((v) => (v || 0) > 0) ? cfg.levelMix : { [cfg.level]: 100 };
  const lk = (Object.keys(mix) as unknown as string[]).map(Number).filter((l) => (mix as any)[l] > 0) as Level[];
  apportion(total, lk.map((l) => (mix as any)[l])).forEach((c, i) => {
    for (let k = 0; k < c; k++) levels.push(lk[i]);
  });
  // bloom per item across the whole exam, then dealt to formats that can express it
  const bloomPool = bloomCounts(cfg, total, cfg.level);
  const slots: Slot[] = [];
  const order: QFormat[] = ['essay', 'mcq', 'identification', 'fib']; // essays first so they claim higher-order levels
  const remaining = [...bloomPool];
  let li = 0;
  for (const f of order) {
    for (let i = 0; i < cfg.formats[f]; i++) {
      // pick the first remaining bloom the format supports, else map to nearest
      let idx = remaining.findIndex((b) => FORMAT_BLOOMS[f].includes(b));
      let requested: Bloom;
      if (idx < 0) {
        idx = 0;
        requested = remaining[0] ?? 'remember';
      } else requested = remaining[idx];
      remaining.splice(idx, 1);
      slots.push({ format: f, requestedBloom: requested, bloom: nearestBloom(f, requested), level: levels[li++] ?? cfg.level });
    }
  }
  return slots;
}

function finalize(d: Draft, level: Level, cfg: ExamConfig, existing: Set<string>, cap: number): Question {
  const now = Date.now();
  const L = LEVELS[level - 1];
  const f = d.features;
  const preview: string[] = [`${L.code} ${L.name}: ${L.summary}`];
  preview.push(`Approach: ${d.approachLabel} — cognitive process “${BLOOM_INFO[d.bloom].label}” (${BLOOM_INFO[d.bloom].desc.toLowerCase()})`);
  if (f.distractorSim !== null) {
    const band = f.distractorSim >= 0.35 ? 'high' : f.distractorSim >= 0.18 ? 'moderate' : 'low';
    preview.push(`Distractors: mean semantic similarity to the key ${f.distractorSim.toFixed(2)} (${band})${f.nearNeighbor ? ' — nearest-neighbor concepts selected to model common confusions' : ''}.`);
  }
  if (f.negative) preview.push('Negative stem: the examinee must identify the exception rather than recognize a fact.');
  if (f.statements) preview.push(`${f.statements} statements must each be judged independently.`);
  if (f.concepts > 2) preview.push(`Engages ${f.concepts} concepts${f.chapters > 1 ? ` across ${f.chapters} chapters` : ''}.`);
  preview.push(f.verbatim && d.basis === 'direct' ? 'Answer is stated directly in the source.' : 'Answer requires applying or inferring from source statements (not verbatim recall).');
  preview.push(...f.notes);
  const bloomRank = BLOOMS.indexOf(d.bloom) / 5;
  const score = clamp(
    0.1 + bloomRank * 0.3 + (f.distractorSim ?? 0.15) * 0.6 + (f.negative ? 0.08 : 0) + (f.statements ? 0.05 * f.statements : 0) + (f.chapters > 1 ? 0.05 : 0) + (f.inference ? 0.06 : 0) + (level - 1) * 0.03,
    0, 1,
  );
  const hash = hashString(`${d.format}|${normAnswer(d.stem)}|${normAnswer(d.answer)}`);
  const q: Question = {
    id: uid('q'), format: d.format, approach: d.approach, approachLabel: d.approachLabel, stem: d.stem, options: d.options, answer: d.answer, blanks: d.blanks,
    alternatives: d.alternatives, modelAnswer: d.modelAnswer, essentialConcepts: d.essentialConcepts, rubric: d.rubric, points: d.format === 'essay' ? cfg.essayPoints : d.points,
    explanation: d.explanation, conceptTested: d.conceptTested, background: d.background, level, bloom: d.bloom, basis: d.basis, difficultyPreview: preview, difficultyScore: score,
    sources: d.sources, quality: [], hash, docIds: [...new Set(d.sources.map((s) => s.docId).filter(Boolean))], conceptIds: d.conceptIds, tags: [], archived: false,
    createdAt: now, updatedAt: now, usage: [], stats: [],
  };
  q.quality = reviewQuestion(q, existing, cap);
  return q;
}

export async function generateExam(cfg: ExamConfig, onProgress?: (msg: string, f: number) => void): Promise<GenerationResult> {
  const settings = await getSettings();
  const seed = cfg.seed ?? (Date.now() & 0x7fffffff);
  const rng = makeRng(seed);
  onProgress?.('GENERATING EXAMINATION MATRIX — loading selected material', 0.02);
  const ctx: GenContext = await buildContext(cfg.scopes, cfg.topic, rng, {
    level: cfg.level, mcqOptions: cfg.mcqOptions, blanks: cfg.blanksPerItem, essayPoints: cfg.essayPoints, distinctCap: settings.distinctnessCap,
  });
  const scopeStats = {
    sentences: ctx.sentences.length, concepts: ctx.concepts.length,
    definitions: ctx.facts.filter((f) => f.kind === 'definition').length, enumerations: ctx.facts.filter((f) => f.kind === 'enumeration').length,
    examples: ctx.facts.filter((f) => f.kind === 'example').length, causal: ctx.facts.filter((f) => f.kind === 'causal').length,
    attributions: ctx.facts.filter((f) => f.kind === 'attribution').length,
  };
  const notes: string[] = [];
  if (!ctx.sentences.length) {
    notes.push(cfg.topic ? `INSUFFICIENT SOURCE MATERIAL: the topic “${cfg.topic}” was not found in the selected chapters. No questions were sourced from unrelated material.` : 'INSUFFICIENT SOURCE MATERIAL: the selection contains no indexed text.');
    const slots = planSlots(cfg);
    return { questions: [], reused: [], notes, shortfall: summarizeShortfall(slots), scopeStats };
  }
  const bank = await db.questions.toArray();
  const bankByHash = new Map(bank.map((q) => [q.hash, q]));
  const existing = new Set(bank.map((q) => q.hash));
  const slots = planSlots(cfg);
  for (const s of slots) if (s.bloom !== s.requestedBloom) {
    notes.push(`${FORMAT_LABEL[s.format]} cannot express “${BLOOM_INFO[s.requestedBloom].label}”; nearest supported level “${BLOOM_INFO[s.bloom].label}” was used.`);
  }
  const produced: Question[] = [];
  const reused: Question[] = [];
  const made = new Set<string>();
  const unfilled: Slot[] = [];
  const genUse = new Map<string, number>();
  for (let i = 0; i < slots.length; i++) {
    const slot = slots[i];
    ctx.level = slot.level;
    ctx.bloom = slot.bloom;
    if (i % 3 === 0) {
      onProgress?.(`GENERATING EXAMINATION MATRIX — item ${i + 1} of ${slots.length}`, 0.05 + 0.9 * (i / slots.length));
      await yieldUI();
    }
    const affinity = new Set(LEVEL_AFFINITY[slot.level]);
    const exact = GENERATORS.filter((g) => g.format === slot.format && g.blooms.includes(slot.bloom));
    const fallbacks = GENERATORS.filter((g) => g.format === slot.format && !g.blooms.includes(slot.bloom));
    const rank = (gs: Generator[]) => rng.shuffle(gs).sort((a, b) => Number(affinity.has(b.id)) - Number(affinity.has(a.id)) || (genUse.get(a.id) || 0) - (genUse.get(b.id) || 0));
    let done = false;
    for (const g of [...rank(exact), ...rank(fallbacks)]) {
      for (let attempt = 0; attempt < 3 && !done; attempt++) {
        const d = g.run(ctx);
        if (!d) break;
        if (!g.blooms.includes(slot.bloom)) d.bloom = g.blooms.includes(d.bloom) ? d.bloom : g.blooms[0];
        else if (d.bloom !== slot.bloom && g.blooms.includes(slot.bloom)) d.bloom = slot.bloom;
        const q = finalize(d, slot.level, cfg, existing, settings.distinctnessCap);
        if (made.has(q.hash)) continue;
        if (existing.has(q.hash)) {
          if (cfg.reuseBank) {
            const old = bankByHash.get(q.hash)!;
            if (!reused.some((r) => r.id === old.id)) {
              reused.push(old);
              made.add(q.hash);
              done = true;
            }
          }
          continue; // duplicate of a bank item: skip and try again
        }
        if (q.quality.some((c) => c.status === 'fail')) continue;
        produced.push(q);
        made.add(q.hash);
        const ch = q.sources[0]?.nodeIds[0];
        if (ch) ctx.chapterUse.set(ch, (ctx.chapterUse.get(ch) || 0) + 1);
        genUse.set(g.id, (genUse.get(g.id) || 0) + 1);
        done = true;
      }
      if (done) break;
    }
    if (!done) unfilled.push(slot);
  }
  onProgress?.('COGNITIVE EVALUATION IN PROGRESS — quality review', 0.97);
  const shortfall = summarizeShortfall(unfilled);
  if (unfilled.length) {
    notes.push(
      `INSUFFICIENT SOURCE MATERIAL for ${unfilled.length} of ${slots.length} requested item(s). The selection contains ${scopeStats.definitions} definitions, ${scopeStats.enumerations} classifications, ${scopeStats.examples} worked examples, ${scopeStats.causal} cause–effect statements and ${scopeStats.attributions} attributions. NOEMA does not invent content to fill the gap — widen the selection, lower the difficulty, or change the format mix.`,
    );
  }
  if (cfg.reuseBank && reused.length) notes.push(`${reused.length} equivalent item(s) were reused from the Question Archive instead of being duplicated.`);
  return { questions: produced, reused, notes: [...new Set(notes)], shortfall, scopeStats };
}

function summarizeShortfall(slots: Slot[]) {
  const m = new Map<string, { format: QFormat; bloom: Bloom; level: Level; missing: number }>();
  for (const s of slots) {
    const k = `${s.format}|${s.bloom}|${s.level}`;
    const e = m.get(k) || { format: s.format, bloom: s.bloom, level: s.level, missing: 0 };
    e.missing++;
    m.set(k, e);
  }
  return [...m.values()];
}

/** Regenerate a single item with the same format/level/bloom from the same configuration. */
export async function regenerateOne(cfg: ExamConfig, like: Question, avoid: Set<string>): Promise<Question | null> {
  const settings = await getSettings();
  const rng = makeRng((Date.now() ^ Math.floor(Math.random() * 1e9)) & 0x7fffffff);
  const ctx = await buildContext(cfg.scopes, cfg.topic, rng, { level: like.level, mcqOptions: cfg.mcqOptions, blanks: cfg.blanksPerItem, essayPoints: cfg.essayPoints, distinctCap: settings.distinctnessCap });
  for (const id of like.conceptIds) ctx.usedConcepts.set(id, 5);
  const bank = new Set((await db.questions.toArray()).map((q) => q.hash));
  const gens = rng.shuffle(GENERATORS.filter((g) => g.format === like.format)).sort((a, b) => Number(b.blooms.includes(like.bloom)) - Number(a.blooms.includes(like.bloom)) || Number(b.id === like.approach) - Number(a.id === like.approach));
  for (const g of gens) {
    for (let k = 0; k < 4; k++) {
      const d = g.run(ctx);
      if (!d) break;
      const q = finalize(d, like.level, cfg, bank, settings.distinctnessCap);
      if (avoid.has(q.hash) || bank.has(q.hash) || q.quality.some((c) => c.status === 'fail')) continue;
      return q;
    }
  }
  return null;
}

/** Balanced answer positions for printed forms: the key cycles through A–E. */
export function balancedPrintOrder(questions: Question[], seed: number): Record<string, string[]> {
  const rng = makeRng(seed);
  const out: Record<string, string[]> = {};
  const counters = new Map<number, number[]>();
  for (const q of questions) {
    if (q.format !== 'mcq' || !q.options) continue;
    const n = q.options.length;
    let seq = counters.get(n);
    if (!seq || !seq.length) {
      seq = rng.shuffle([...Array(n).keys()]);
      counters.set(n, seq);
    }
    const pos = seq.shift()!;
    const key = q.options.find((o) => o.correct)!;
    const rest = rng.shuffle(q.options.filter((o) => !o.correct));
    const order = rest.map((o) => o.id);
    order.splice(pos, 0, key.id);
    out[q.id] = order;
  }
  return out;
}

const PRINT_SECTIONS: QFormat[] = ['mcq', 'identification', 'fib', 'essay'];
/** Exams store items in printed order (by section) so item numbers match paper forms, CSV imports and analysis. */
export function printSorted(qs: Question[]): Question[] {
  return PRINT_SECTIONS.flatMap((f) => qs.filter((q) => q.format === f));
}

export async function saveExam(cfg: ExamConfig, questions0: Question[], notes: string[], protocol: Exam['protocol'] = 'standard', blueprintId?: string): Promise<Exam> {
  const now = Date.now();
  const questions = printSorted(questions0);
  const exam: Exam = {
    id: uid('exam'), title: cfg.title, config: cfg, questionIds: questions.map((q) => q.id), printOrder: balancedPrintOrder(questions, now & 0xffff), createdAt: now, updatedAt: now,
    protocol, notes, blueprintId, archived: false,
  };
  await db.transaction('rw', [db.questions, db.exams], async () => {
    for (const q of questions) {
      const existing = await db.questions.get(q.id);
      const usage = [...(existing?.usage || q.usage), { examId: exam.id, at: now }];
      await db.questions.put({ ...(existing || q), usage });
    }
    await db.exams.put(exam);
  });
  return exam;
}

export async function addQuestionsToExam(examId: string, qids: string[]) {
  const exam = await db.exams.get(examId);
  if (!exam) return;
  const ids = [...exam.questionIds, ...qids.filter((id) => !exam.questionIds.includes(id))];
  const qs = printSorted((await db.questions.bulkGet(ids)).filter(Boolean) as Question[]);
  await db.exams.put({ ...exam, questionIds: qs.map((q) => q.id), printOrder: balancedPrintOrder(qs, Date.now() & 0xffff), updatedAt: Date.now() });
  for (const id of qids) {
    const q = await db.questions.get(id);
    if (q) await db.questions.update(id, { usage: [...q.usage, { examId, at: Date.now() }] });
  }
}

export async function createExamFromQuestions(title: string, qs: Question[], base?: Partial<ExamConfig>) {
  const cfg = { ...defaultConfig(), ...base, title };
  const scopes = [...new Set(qs.flatMap((q) => q.docIds))].map((docId) => ({ docId, nodeIds: [] }));
  cfg.scopes = scopes;
  cfg.formats = {
    mcq: qs.filter((q) => q.format === 'mcq').length, fib: qs.filter((q) => q.format === 'fib').length,
    identification: qs.filter((q) => q.format === 'identification').length, essay: qs.filter((q) => q.format === 'essay').length,
  };
  return saveExam(cfg, qs, ['Assembled from the Question Archive.']);
}

/** Replace an exam's question list (keeps printed answer positions balanced and items in printed order). */
export async function setExamQuestions(examId: string, ids: string[]) {
  const exam = await db.exams.get(examId);
  if (!exam) return;
  const qs = printSorted((await db.questions.bulkGet(ids)).filter(Boolean) as Question[]);
  const formats = { mcq: 0, identification: 0, fib: 0, essay: 0 };
  for (const q of qs) formats[q.format]++;
  await db.exams.put({ ...exam, questionIds: qs.map((q) => q.id), printOrder: balancedPrintOrder(qs, Date.now() & 0xffff), config: { ...exam.config, formats }, updatedAt: Date.now() });
}
