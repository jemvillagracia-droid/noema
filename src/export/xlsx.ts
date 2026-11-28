import type { Blueprint, Exam, Question } from '../types';
import type { Analysis } from '../engine/psychometrics';
import { FORMAT_LABEL, levelCode, BLOOM_INFO } from '../engine/levels';
import { keyText, orderedOptions } from './model';
import { citeShort } from '../engine/context';
import { LETTERS } from '../lib/util';
import type { Performance } from '../engine/analytics';

async function book(sheets: { name: string; rows: (string | number | null)[][]; widths?: number[] }[]): Promise<Blob> {
  const XLSX = await import('xlsx');
  const wb = XLSX.utils.book_new();
  for (const s of sheets) {
    const ws = XLSX.utils.aoa_to_sheet(s.rows);
    if (s.widths) ws['!cols'] = s.widths.map((w) => ({ wch: w }));
    XLSX.utils.book_append_sheet(wb, ws, s.name.slice(0, 31));
  }
  const out = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
  return new Blob([out], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}

const ORDER: Question['format'][] = ['mcq', 'identification', 'fib', 'essay'];

export function answerKeyXlsx(exam: Exam, qs: Question[]) {
  const list = ORDER.flatMap((f) => qs.filter((q) => q.format === f));
  const rows: (string | number | null)[][] = [['Item', 'Format', 'Question', 'Answer', 'Key letter', 'Points', 'Level', 'Bloom', 'Concept', 'Explanation', 'Source', 'Page']];
  list.forEach((q, i) => {
    const letter = q.format === 'mcq' ? LETTERS[orderedOptions(exam, q).findIndex((o) => o.correct)] : '';
    rows.push([i + 1, FORMAT_LABEL[q.format], q.stem, keyText(exam, q), letter, q.format === 'fib' ? q.blanks?.length || 1 : q.points, levelCode(q.level), BLOOM_INFO[q.bloom].label, q.conceptTested, q.explanation, q.sources[0] ? citeShort(q.sources[0]) : '', q.sources[0]?.page ?? '']);
  });
  return book([{ name: 'Answer Key', rows, widths: [6, 16, 60, 40, 8, 7, 8, 11, 24, 60, 40, 6] }]);
}

export function itemAnalysisXlsx(exam: Exam, an: Analysis) {
  const items: (string | number | null)[][] = [['Item', 'Format', 'Difficulty Index (p)', 'Difficulty', 'Discrimination Index (D)', 'Discrimination', 'Item-total r', 'Upper p', 'Lower p', 'Omitted', 'Correct Answer', 'Recommendation', 'Explanation', 'Generation level (not empirical)']];
  for (const r of an.items) items.push([r.number, FORMAT_LABEL[r.format], r.p, r.pLabel, r.d, r.dLabel, r.rpb, r.upperP, r.lowerP, r.omitted, r.key, r.recommendation, r.reason, `L${r.generationLevel}`]);
  const dist: (string | number | null)[][] = [['Item', 'Option', 'Key', 'Text', 'Count', 'Proportion', 'Upper', 'Lower', 'Flag']];
  for (const r of an.items) for (const d of r.distractors) dist.push([r.number, d.letter, d.correct ? 'KEY' : '', d.text, d.count, d.prop, d.upper, d.lower, d.flag]);
  const t = an.test;
  const sum: (string | number | null)[][] = [
    ['Examination', exam.title], ['Examinees (N)', t.n], ['Items (k)', t.k], ['Dichotomous items', t.kDich], ['Mean', t.mean], ['SD', t.sd], ['Min', t.min], ['Max', t.max], ['Max possible', t.maxPossible],
    ['KR-20', t.kr20], ["Cronbach's alpha", t.alpha], ['SEM', t.sem], ['Group size (each)', t.groupSize], [], ['Notes'], ...t.warnings.map((w) => [w]),
  ];
  const ex: (string | number | null)[][] = [['Rank', 'Examinee', 'Total', 'Percent', 'Group', 'Source'], ...an.examinees.map((e, i) => [i + 1, e.name, e.total, e.percent, e.group, e.source])];
  return book([
    { name: 'Item Analysis', rows: items, widths: [6, 16, 10, 14, 10, 18, 10, 8, 8, 8, 40, 14, 60, 14] },
    { name: 'Distractors', rows: dist, widths: [6, 7, 6, 50, 7, 10, 7, 7, 34] },
    { name: 'Test Summary', rows: sum, widths: [24, 60] },
    { name: 'Examinees', rows: ex, widths: [6, 28, 8, 8, 8, 8] },
  ]);
}

export function blueprintXlsx(bp: Blueprint) {
  const blooms = Object.keys(BLOOM_INFO) as (keyof typeof BLOOM_INFO)[];
  const rows: (string | number | null)[][] = [[bp.title], [bp.subject], [], ['Topic / Chapter', 'Learning competency', 'Weight (%)', ...blooms.map((b) => BLOOM_INFO[b].label), 'Items']];
  for (const r of bp.rows) rows.push([r.topic, r.competency, r.weight, ...blooms.map((b) => r.bloom[b] || 0), r.items]);
  rows.push(['TOTAL', '', bp.rows.reduce((a, r) => a + r.weight, 0), ...blooms.map((b) => bp.rows.reduce((a, r) => a + (r.bloom[b] || 0), 0)), bp.rows.reduce((a, r) => a + r.items, 0)]);
  return book([{ name: 'Table of Specifications', rows, widths: [36, 36, 10, 10, 11, 8, 9, 9, 8, 7] }]);
}

export function performanceXlsx(name: string, p: Performance) {
  return book([
    { name: 'History', rows: [['Date', 'Examination', 'Mode', 'Percent'], ...p.trend.map((t) => [new Date(t.at).toISOString().slice(0, 10), t.title, t.mode, t.percent])], widths: [12, 50, 12, 10] },
    { name: 'By Chapter', rows: [['Chapter', 'Responses', 'Accuracy'], ...p.byChapter.map((b) => [b.label, b.total, b.acc])], widths: [60, 10, 10] },
    { name: 'Missed Concepts', rows: [['Concept', 'Responses', 'Accuracy'], ...p.missedConcepts.map((b) => [b.label, b.total, b.acc])], widths: [50, 10, 10] },
  ]).then((b) => (void name, b));
}
