import type { QualityCheck, Question } from '../types';
import { containsTerm, normAnswer, wordCount } from '../lib/nlp';

/** Question-quality review performed before an item can be saved. */
export function reviewQuestion(q: Question, existingHashes: Set<string>, cap = 0.8): QualityCheck[] {
  const out: QualityCheck[] = [];
  const add = (name: string, status: QualityCheck['status'], note: string) => out.push({ name, status, note });

  // grounding
  const grounded = q.sources.length > 0 && q.sources.every((s) => s.passage && s.sentenceIds.length);
  add('Grounded in source', grounded ? 'pass' : 'fail', grounded ? `${q.sources.length} supporting passage(s) attached.` : 'No supporting passage found.');
  const pages = q.sources.filter((s) => s.page !== null).length;
  add('Location reference', pages ? 'pass' : 'warn', pages ? 'Page reference taken from the document.' : 'Source carries no page markers — chapter/section given instead (no page number invented).');
  add('Basis', 'pass', q.basis === 'direct' ? 'Directly stated in the source.' : 'Requires reasonable application or inference from source statements.');

  if (q.format === 'mcq' && q.options) {
    const correct = q.options.filter((o) => o.correct).length;
    add('Single keyed answer', correct === 1 ? 'pass' : 'fail', correct === 1 ? 'Exactly one option is keyed correct.' : `${correct} options keyed correct.`);
    const norm = q.options.map((o) => normAnswer(o.text));
    const unique = new Set(norm).size === norm.length;
    add('Distinct options', unique ? 'pass' : 'fail', unique ? 'All options are distinct.' : 'Duplicate option text detected.');
    const key = q.options.find((o) => o.correct);
    if (key) {
      const lens = q.options.filter((o) => !o.correct).map((o) => o.text.length);
      const mean = lens.reduce((a, b) => a + b, 0) / (lens.length || 1);
      const longest = key.text.length > 30 && key.text.length > Math.max(...lens) * 1.35 && key.text.length > mean * 1.5;
      add('Length cue', longest ? 'warn' : 'pass', longest ? 'Keyed option is noticeably longer than the distractors.' : 'No length cue toward the key.');
      const stemLeak = wordCount(key.text) <= 6 && containsTerm(q.stem, key.text) && !/^(both|a is|all of)/i.test(key.text);
      add('No answer in stem', stemLeak ? 'fail' : 'pass', stemLeak ? 'The keyed answer appears verbatim in the stem.' : 'Stem does not reveal the key.');
    }
    if (/\bEXCEPT\b|\bNOT\b|\bLEAST\b/.test(q.stem)) add('Negative stem', 'pass', 'Negative word is capitalized for visibility.');
    const grammar = /\b(an?)\s*$/.test(q.stem.trim());
    add('Grammatical cue', grammar ? 'warn' : 'pass', grammar ? 'Stem ends with an article that may cue the answer.' : 'No article/number agreement cue.');
  }
  if (q.format === 'fib') {
    const ok = !!q.blanks?.length && q.blanks.every((b) => !containsTerm(q.stem, b.answer));
    add('Blank integrity', ok ? 'pass' : 'fail', ok ? `${q.blanks?.length} blank(s); answers not visible elsewhere in the stem.` : 'A blanked answer is still visible in the stem.');
  }
  if (q.format === 'identification') {
    const leak = containsTerm(q.stem, q.answer);
    add('No answer in prompt', leak ? 'fail' : 'pass', leak ? 'The expected answer appears in the prompt.' : 'Prompt does not reveal the answer.');
  }
  if (q.format === 'essay') {
    const pts = (q.rubric || []).reduce((a, r) => a + r.points, 0);
    add('Rubric', pts === q.points ? 'pass' : 'warn', `Rubric totals ${pts} of ${q.points} points.`);
  }
  const words = wordCount(q.stem);
  add('Stem clarity', words <= 120 ? 'pass' : 'warn', words <= 120 ? `${words} words.` : `Long stem (${words} words) — consider trimming.`);
  const dup = existingHashes.has(q.hash);
  add('Duplicate check', dup ? 'warn' : 'pass', dup ? 'An equivalent question already exists in the bank.' : 'Not a duplicate of any bank item.');
  void cap;
  return out;
}

export function qualityStatus(q: Question): 'pass' | 'warn' | 'fail' {
  if (q.quality.some((c) => c.status === 'fail')) return 'fail';
  if (q.quality.some((c) => c.status === 'warn' && c.name !== 'Location reference')) return 'warn';
  return 'pass';
}
