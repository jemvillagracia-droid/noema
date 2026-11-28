import type { Bloom, Level, QFormat } from '../types';

export const LEVELS: { level: Level; code: string; name: string; summary: string; traits: string[] }[] = [
  { level: 1, code: 'L1', name: 'Basic', summary: 'Definitions and key terms.', traits: ['Simple definitions', 'Basic terminology', 'Direct factual recall', 'Distractors drawn from distant topics'] },
  { level: 2, code: 'L2', name: 'Standard', summary: 'Typical exam questions.', traits: ['Conceptual understanding', 'Basic application', 'Identification of principles', 'Straightforward comparisons'] },
  { level: 3, code: 'L3', name: 'Advanced', summary: 'Situations and similar concepts.', traits: ['Application of theories', 'Situational questions', 'Distinguishing similar concepts', 'Distractors from the same chapter'] },
  { level: 4, code: 'L4', name: 'Expert', summary: 'Board-exam style, close choices.', traits: ['Case scenarios', 'Integration of multiple concepts', 'Statement analysis', 'Semantically close distractors'] },
  { level: 5, code: 'L5', name: 'Very hard', summary: 'Multi-step, subtle distinctions.', traits: ['Multidimensional items', 'Subtle distinctions', 'Multi-step reasoning', 'Integration of distant concepts'] },
  { level: 6, code: 'L6', name: 'Top 1', summary: 'Hardest: for aiming to rank first.', traits: ['Nearest-neighbor distractors (common confusions)', 'Exceptions and limitations', 'Multi-concept discrimination', 'Every key remains source-defensible'] },
];

export const levelName = (l: Level) => LEVELS[l - 1].name;
export const levelCode = (l: Level) => LEVELS[l - 1].code;

export const BLOOM_INFO: Record<Bloom, { label: string; verb: string; desc: string }> = {
  remember: { label: 'Remember', verb: 'recall', desc: 'Retrieve definitions, terms and facts.' },
  understand: { label: 'Understand', verb: 'explain', desc: 'Interpret, classify, summarize, and compare meanings.' },
  apply: { label: 'Apply', verb: 'apply', desc: 'Use a concept in a concrete situation or example.' },
  analyze: { label: 'Analyze', verb: 'differentiate', desc: 'Distinguish, organize, and examine relationships among ideas.' },
  evaluate: { label: 'Evaluate', verb: 'judge', desc: 'Judge the truth of claims and the validity of reasoning.' },
  create: { label: 'Create', verb: 'construct', desc: 'Integrate ideas into a new structure or proposal.' },
};

/** Automatic Bloom distribution by difficulty (percent). Difficulty and cognitive level remain independent when set manually. */
export const AUTO_BLOOM: Record<Level, Partial<Record<Bloom, number>>> = {
  1: { remember: 70, understand: 30 },
  2: { remember: 35, understand: 40, apply: 25 },
  3: { understand: 20, apply: 35, analyze: 35, evaluate: 10 },
  4: { apply: 30, analyze: 40, evaluate: 30 },
  5: { apply: 25, analyze: 40, evaluate: 35 },
  6: { apply: 25, analyze: 40, evaluate: 35 },
};

/** Cognitive levels each format can express; requests outside are mapped to the nearest supported level. */
export const FORMAT_BLOOMS: Record<QFormat, Bloom[]> = {
  mcq: ['remember', 'understand', 'apply', 'analyze', 'evaluate'],
  fib: ['remember', 'understand'],
  identification: ['remember', 'understand', 'apply'],
  essay: ['understand', 'apply', 'analyze', 'evaluate', 'create'],
};

const ORDER: Bloom[] = ['remember', 'understand', 'apply', 'analyze', 'evaluate', 'create'];
export function nearestBloom(format: QFormat, b: Bloom): Bloom {
  const ok = FORMAT_BLOOMS[format];
  if (ok.includes(b)) return b;
  const i = ORDER.indexOf(b);
  return ok.slice().sort((x, y) => Math.abs(ORDER.indexOf(x) - i) - Math.abs(ORDER.indexOf(y) - i))[0];
}

export const FORMAT_LABEL: Record<QFormat, string> = {
  mcq: 'Multiple Choice',
  fib: 'Fill-in-the-Blanks',
  identification: 'Identification',
  essay: 'Essay / Short Answer',
};
