// A small format-neutral document model rendered to Word (.docx) and PDF.
import type { Blueprint, DocRecord, Exam, ExportTemplate, Question } from '../types';
import type { Analysis } from '../engine/psychometrics';
import type { Performance } from '../engine/analytics';
import { FORMAT_LABEL, levelCode, levelName, BLOOM_INFO } from '../engine/levels';
import { LETTERS, fmtDay, fmtNum, pct } from '../lib/util';
import { citeShort } from '../engine/context';

export type El =
  | { t: 'title'; text: string }
  | { t: 'subtitle'; text: string }
  | { t: 'h'; text: string }
  | { t: 'p'; text: string; bold?: boolean; italic?: boolean; small?: boolean }
  | { t: 'fields'; items: string[] }
  | { t: 'q'; num: number; stem: string; options?: string[]; lines?: number; points?: string }
  | { t: 'table'; head: string[]; rows: string[][]; widths?: number[] }
  | { t: 'break' };

export interface DocModel {
  title: string;
  template: ExportTemplate;
  els: El[];
  landscape?: boolean;
}

export function orderedOptions(exam: Exam, q: Question) {
  const order = exam.printOrder[q.id] || q.options?.map((o) => o.id) || [];
  return order.map((id) => q.options!.find((o) => o.id === id)!).filter(Boolean);
}

const SECTION_ORDER: Question['format'][] = ['mcq', 'identification', 'fib', 'essay'];
const SECTION_INSTR: Record<Question['format'], string> = {
  mcq: 'Choose the letter of the single best answer.',
  identification: 'Write the term, concept, or name being described.',
  fib: 'Supply the missing word or phrase in each numbered blank.',
  essay: 'Answer in complete sentences. Points are indicated for each item.',
};

function header(tpl: ExportTemplate, title: string, subject?: string): El[] {
  const els: El[] = [{ t: 'title', text: tpl.institution || 'Examination' }, { t: 'subtitle', text: title }];
  if (subject || tpl.subject) els.push({ t: 'p', text: subject || tpl.subject, italic: true });
  if (tpl.headerText) els.push({ t: 'p', text: tpl.headerText, small: true });
  return els;
}

export function questionnaire(exam: Exam, qs: Question[], tpl: ExportTemplate): DocModel {
  const els = header(tpl, exam.title);
  const f: string[] = [];
  if (tpl.includeNameLine) f.push('Name: ______________________________');
  if (tpl.includeDateLine) f.push('Date: ________________');
  if (tpl.includeScoreLine) f.push(`Score: ________ / ${qs.reduce((a, q) => a + (q.format === 'fib' ? q.blanks?.length || 1 : q.points), 0)}`);
  if (f.length) els.push({ t: 'fields', items: f });
  if (tpl.instructions) els.push({ t: 'p', text: `Instructions: ${tpl.instructions}` });
  if (exam.config.timeLimitMin) els.push({ t: 'p', text: `Time limit: ${exam.config.timeLimitMin} minutes.`, small: true });
  let n = 0;
  let part = 0;
  for (const fmt of SECTION_ORDER) {
    const list = qs.filter((q) => q.format === fmt);
    if (!list.length) continue;
    part++;
    els.push({ t: 'h', text: `Part ${['I', 'II', 'III', 'IV'][part - 1]}. ${FORMAT_LABEL[fmt]}` });
    els.push({ t: 'p', text: SECTION_INSTR[fmt], italic: true });
    for (const q of list) {
      n++;
      if (fmt === 'mcq') els.push({ t: 'q', num: n, stem: q.stem, options: orderedOptions(exam, q).map((o, i) => `${LETTERS[i]}. ${o.text}`) });
      else if (fmt === 'essay') els.push({ t: 'q', num: n, stem: q.stem, lines: 8, points: `${q.points} pts` });
      else if (fmt === 'fib') els.push({ t: 'q', num: n, stem: q.stem, points: q.blanks && q.blanks.length > 1 ? `${q.blanks.length} pts` : undefined });
      else els.push({ t: 'q', num: n, stem: q.stem, lines: 1 });
    }
  }
  if (tpl.includeAnswerSheet && qs.some((q) => q.format === 'mcq')) {
    els.push({ t: 'break' });
    els.push({ t: 'subtitle', text: 'Answer Sheet' });
    if (tpl.includeNameLine) els.push({ t: 'fields', items: ['Name: ______________________________', `Examination: ${exam.title}`] });
    const rows: string[][] = [];
    let i = 0;
    for (const fmt of SECTION_ORDER) for (const q of qs.filter((x) => x.format === fmt)) {
      i++;
      if (fmt === 'mcq') rows.push([String(i), orderedOptions(exam, q).map((_, k) => `( ${LETTERS[k]} )`).join('  ')]);
      else if (fmt !== 'essay') rows.push([String(i), '______________________________']);
    }
    els.push({ t: 'table', head: ['Item', 'Response'], rows, widths: [15, 85] });
  }
  return { title: exam.title, template: tpl, els };
}

function ordered(qs: Question[]) {
  return SECTION_ORDER.flatMap((f) => qs.filter((q) => q.format === f));
}

export function keyText(exam: Exam, q: Question): string {
  if (q.format === 'mcq') {
    const opts = orderedOptions(exam, q);
    const i = opts.findIndex((o) => o.correct);
    return `${LETTERS[i]}. ${opts[i]?.text}`;
  }
  if (q.format === 'fib') return (q.blanks || []).map((b, i) => `(${i + 1}) ${b.answer}${b.alternatives.length ? ` [also: ${b.alternatives.join(', ')}]` : ''}`).join('; ');
  if (q.format === 'identification') return `${q.answer}${q.alternatives?.length ? ` [also accepted: ${q.alternatives.join(', ')}]` : ''}`;
  return 'See model answer and rubric';
}

export function answerKey(exam: Exam, qs: Question[], tpl: ExportTemplate, withRationale: boolean): DocModel {
  const els = header(tpl, `${exam.title} — Answer Key`);
  els.push({ t: 'p', text: 'Confidential: for examiner use only.', italic: true });
  const list = ordered(qs);
  els.push({ t: 'table', head: ['#', 'Type', 'Answer', 'Level', 'Bloom', 'Source'], rows: list.map((q, i) => [String(i + 1), FORMAT_LABEL[q.format], keyText(exam, q), levelCode(q.level), BLOOM_INFO[q.bloom].label, q.sources[0] ? citeShort(q.sources[0]) : '']), widths: [5, 12, 38, 8, 10, 27] });
  if (withRationale) {
    els.push({ t: 'break' });
    els.push({ t: 'subtitle', text: 'Rationales' });
    list.forEach((q, i) => {
      els.push({ t: 'h', text: `Item ${i + 1} — ${q.approachLabel}` });
      els.push({ t: 'p', text: q.stem });
      els.push({ t: 'p', text: `Answer: ${keyText(exam, q)}`, bold: true });
      els.push({ t: 'p', text: `Concept tested: ${q.conceptTested}` });
      els.push({ t: 'p', text: q.explanation });
      if (q.format === 'mcq') for (const [k, o] of orderedOptions(exam, q).entries()) els.push({ t: 'p', text: `${LETTERS[k]}. ${o.rationale}`, small: true });
      if (q.format === 'essay') {
        els.push({ t: 'p', text: `Model answer: ${q.modelAnswer}` });
        els.push({ t: 'p', text: `Essential concepts: ${(q.essentialConcepts || []).join(', ')}` });
        els.push({ t: 'table', head: ['Criterion', 'Description', 'Points'], rows: (q.rubric || []).map((r) => [r.name, r.description, String(r.points)]), widths: [25, 60, 15] });
      }
      if (q.background) els.push({ t: 'p', text: `Background: ${q.background}`, small: true });
      els.push({ t: 'p', text: `Source: ${q.sources.map(citeShort).join(' | ')}`, small: true, italic: true });
    });
  }
  return { title: `${exam.title} — Answer Key`, template: tpl, els };
}

export function itemAnalysisDoc(exam: Exam, an: Analysis, tpl: ExportTemplate): DocModel {
  const els = header(tpl, `${exam.title} — Item Analysis Report`);
  els.push({ t: 'p', text: `Generated ${fmtDay(Date.now())}. Statistics are computed solely from ${an.test.n} recorded examinee response set(s); generation-time difficulty labels are not empirical statistics.`, italic: true });
  els.push({ t: 'h', text: 'Test Summary' });
  els.push({
    t: 'table', head: ['Statistic', 'Value'], widths: [50, 50],
    rows: [
      ['Examinees (N)', String(an.test.n)], ['Items (k)', String(an.test.k)], ['Mean score', `${fmtNum(an.test.mean)} / ${an.test.maxPossible}`], ['Standard deviation', fmtNum(an.test.sd)],
      ['Range', an.test.min === null ? '—' : `${an.test.min} – ${an.test.max}`], ['KR-20', fmtNum(an.test.kr20)], ["Cronbach's alpha", fmtNum(an.test.alpha)], ['Standard error of measurement', fmtNum(an.test.sem)],
      ['Upper/lower group size', String(an.test.groupSize)],
    ],
  });
  if (an.test.warnings.length) for (const w of an.test.warnings) els.push({ t: 'p', text: `Note: ${w}`, small: true, italic: true });
  els.push({ t: 'h', text: 'Item Analysis' });
  els.push({
    t: 'table', head: ['Item', 'Difficulty Index', 'Discrimination Index', 'Correct Answer', 'Interpretation', 'Recommendation'], widths: [6, 13, 15, 26, 18, 22],
    rows: an.items.map((r) => [String(r.number), `${fmtNum(r.p)}`, `${fmtNum(r.d)}`, r.key, `${r.pLabel}; ${r.dLabel}`, `${r.recommendation}: ${r.reason}`]),
  });
  const mcq = an.items.filter((r) => r.distractors.length);
  if (mcq.length) {
    els.push({ t: 'h', text: 'Distractor Analysis' });
    for (const r of mcq) {
      els.push({ t: 'p', text: `Item ${r.number}`, bold: true });
      els.push({ t: 'table', head: ['Option', 'Text', 'Count', '%', 'Upper', 'Lower', 'Flag'], widths: [8, 38, 8, 8, 8, 8, 22], rows: r.distractors.map((d) => [`${d.letter}${d.correct ? ' (key)' : ''}`, d.text, String(d.count), pct(d.prop), String(d.upper), String(d.lower), d.flag]) });
    }
  }
  return { title: `${exam.title} — Item Analysis`, template: tpl, els, landscape: true };
}

export function blueprintDoc(bp: Blueprint, docs: Map<string, DocRecord>, tpl: ExportTemplate): DocModel {
  const blooms = Object.keys(BLOOM_INFO) as (keyof typeof BLOOM_INFO)[];
  const els = header(tpl, `${bp.title} — Table of Specifications`, bp.subject);
  els.push({ t: 'p', text: `Total items: ${bp.totalItems}. Target difficulty: ${levelCode(bp.level)} ${levelName(bp.level)}.` });
  const rows = bp.rows.map((r) => [r.topic, r.competency, `${r.weight}%`, ...blooms.map((b) => String(r.bloom[b] || 0)), String(r.items)]);
  const tot = blooms.map((b) => bp.rows.reduce((a, r) => a + (r.bloom[b] || 0), 0));
  rows.push(['TOTAL', '', `${bp.rows.reduce((a, r) => a + r.weight, 0)}%`, ...tot.map(String), String(bp.rows.reduce((a, r) => a + r.items, 0))]);
  els.push({ t: 'table', head: ['Topic / Chapter', 'Learning competency', 'Weight', ...blooms.map((b) => BLOOM_INFO[b].label), 'Items'], rows, widths: [20, 22, 7, 8, 8, 8, 8, 8, 8, 6] });
  void docs;
  return { title: bp.title, template: tpl, els, landscape: true };
}

export function performanceDoc(examinee: string, perf: Performance, tpl: ExportTemplate): DocModel {
  const els = header(tpl, `Individual Performance Report — ${examinee}`);
  els.push({ t: 'p', text: `Generated ${fmtDay(Date.now())} from ${perf.count} submitted examination(s).`, italic: true });
  els.push({ t: 'table', head: ['Measure', 'Value'], widths: [50, 50], rows: [['Examinations taken', String(perf.count)], ['Average score', pct(perf.avg, 1)], ['Highest score', pct(perf.high, 1)], ['Lowest score', pct(perf.low, 1)]] });
  els.push({ t: 'h', text: 'Examination History' });
  els.push({ t: 'table', head: ['Date', 'Examination', 'Mode', 'Score'], widths: [20, 50, 15, 15], rows: perf.trend.map((t) => [fmtDay(t.at), t.title, t.mode, pct(t.percent, 1)]) });
  els.push({ t: 'h', text: 'Accuracy by Chapter' });
  els.push({ t: 'table', head: ['Chapter', 'Responses', 'Accuracy'], widths: [60, 20, 20], rows: perf.byChapter.map((b) => [b.label, String(b.total), pct(b.acc)]) });
  els.push({ t: 'h', text: 'Accuracy by Difficulty and Cognitive Level' });
  els.push({ t: 'table', head: ['Dimension', 'Responses', 'Accuracy'], widths: [60, 20, 20], rows: [...perf.byLevel.map((b) => [b.label, String(b.total), pct(b.acc)]), ...perf.byBloom.map((b) => [BLOOM_INFO[b.key as keyof typeof BLOOM_INFO].label, String(b.total), pct(b.acc)])] });
  if (perf.missedConcepts.length) {
    els.push({ t: 'h', text: 'Frequently Missed Concepts' });
    els.push({ t: 'table', head: ['Concept', 'Missed', 'Accuracy'], widths: [60, 20, 20], rows: perf.missedConcepts.map((b) => [b.label, String(b.total - Math.round(b.correct)), pct(b.acc)]) });
  }
  if (perf.recommendations.length) {
    els.push({ t: 'h', text: 'Learning Recommendations' });
    for (const r of perf.recommendations) {
      els.push({ t: 'p', text: r.title, bold: true });
      els.push({ t: 'p', text: `${r.detail}${r.concepts.length ? ` Concepts: ${r.concepts.join(', ')}.` : ''}` });
    }
  }
  return { title: `Performance — ${examinee}`, template: tpl, els };
}
