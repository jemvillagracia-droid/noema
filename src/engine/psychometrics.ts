// NOEMA-ANALYTICS — classical test theory item analysis computed ONLY from recorded responses.
import type { Attempt, Exam, Question, Settings } from '../types';

export interface DistractorRow {
  optionId: string;
  letter: string;
  text: string;
  correct: boolean;
  count: number;
  prop: number;
  upper: number;
  lower: number;
  flag: string;
}

export interface ItemRow {
  qid: string;
  number: number;
  format: Question['format'];
  stem: string;
  key: string;
  dichotomous: boolean;
  n: number;
  p: number | null;
  pLabel: string;
  d: number | null;
  dLabel: string;
  rpb: number | null;
  upperP: number | null;
  lowerP: number | null;
  omitted: number;
  distractors: DistractorRow[];
  recommendation: 'Retain' | 'Review' | 'Revise' | 'Replace' | 'Insufficient data';
  reason: string;
  generationLevel: number;
}

export interface TestStats {
  n: number;
  k: number;
  kDich: number;
  mean: number | null;
  sd: number | null;
  min: number | null;
  max: number | null;
  maxPossible: number;
  kr20: number | null;
  alpha: number | null;
  sem: number | null;
  groupSize: number;
  warnings: string[];
}

export interface Analysis {
  items: ItemRow[];
  test: TestStats;
  examinees: { id: string; name: string; total: number; percent: number; group: 'upper' | 'lower' | 'middle'; source: string }[];
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);
const variance = (xs: number[]) => {
  if (xs.length < 2) return NaN;
  const m = mean(xs);
  return xs.reduce((a, b) => a + (b - m) ** 2, 0) / xs.length; // population variance (CTT convention)
};
function corr(x: number[], y: number[]) {
  const mx = mean(x), my = mean(y);
  let sxy = 0, sxx = 0, syy = 0;
  for (let i = 0; i < x.length; i++) {
    sxy += (x[i] - mx) * (y[i] - my);
    sxx += (x[i] - mx) ** 2;
    syy += (y[i] - my) ** 2;
  }
  return sxx && syy ? sxy / Math.sqrt(sxx * syy) : NaN;
}

export function labelP(p: number | null, s: Settings) {
  if (p === null) return '—';
  for (const b of s.difficultyBands) if (p <= b.max + 1e-9) return b.label;
  return s.difficultyBands[s.difficultyBands.length - 1].label;
}
export function labelD(d: number | null, s: Settings) {
  if (d === null) return '—';
  const bands = [...s.discriminationBands].sort((a, b) => (b.min ?? -Infinity) - (a.min ?? -Infinity));
  for (const b of bands) if (d >= (b.min ?? -Infinity) - 1e-9) return b.label;
  return bands[bands.length - 1].label;
}

export function analyze(exam: Exam, questions: Question[], attempts: Attempt[], s: Settings): Analysis {
  const done = attempts.filter((a) => a.status === 'submitted');
  const qmap = new Map(questions.map((q) => [q.id, q]));
  const qids = exam.questionIds.filter((id) => qmap.has(id));
  const N = done.length;
  const warnings: string[] = [];
  const maxOf = (q: Question) => (q.format === 'fib' ? q.blanks?.length || 1 : q.points);
  const isDich = (q: Question) => maxOf(q) === 1 && q.format !== 'essay';
  const scoreOf = (a: Attempt, id: string) => a.scores[id]?.score ?? 0;
  const totals = done.map((a) => qids.reduce((t, id) => t + scoreOf(a, id), 0));
  const maxPossible = qids.reduce((t, id) => t + maxOf(qmap.get(id)!), 0);

  if (N === 0) warnings.push('No submitted responses yet. Item statistics require actual examinee response data — none are estimated.');
  else if (N < 2) warnings.push('Only one examinee: difficulty can be shown, but discrimination and reliability need at least two examinees.');
  else if (N < 10) warnings.push(`Small sample (N = ${N}). Indices are unstable; interpret with caution (≥ 30 examinees recommended).`);
  else if (N < 30) warnings.push(`Moderate sample (N = ${N}). Indices are indicative; ≥ 30 examinees give more stable estimates.`);
  const pendingEssays = done.some((a) => qids.some((id) => qmap.get(id)!.format === 'essay' && a.scores[id] && !a.scores[id].override));
  if (pendingEssays) warnings.push('Some essay scores are provisional (keyword coverage). Review them in the Examination Simulator results for final statistics.');

  // groups
  const order = done.map((a, i) => ({ a, t: totals[i], i })).sort((x, y) => y.t - x.t);
  const g = N >= 2 ? Math.max(1, Math.round(N * s.groupFraction)) : 0;
  const upper = new Set(order.slice(0, g).map((x) => x.a.id));
  const lower = new Set(order.slice(Math.max(g, N - g)).map((x) => x.a.id));
  if (N >= 2 && N < 4) warnings.push('Fewer than four examinees: upper and lower groups contain a single examinee each.');

  const items: ItemRow[] = qids.map((id, idx) => {
    const q = qmap.get(id)!;
    const max = maxOf(q);
    const xs = done.map((a) => scoreOf(a, id) / max);
    const p = N ? mean(xs) : null;
    const up = done.filter((a) => upper.has(a.id)).map((a) => scoreOf(a, id) / max);
    const lo = done.filter((a) => lower.has(a.id)).map((a) => scoreOf(a, id) / max);
    const upperP = up.length ? mean(up) : null;
    const lowerP = lo.length ? mean(lo) : null;
    const d = N >= 2 && upperP !== null && lowerP !== null ? upperP - lowerP : null;
    // corrected item–total correlation
    let rpb: number | null = null;
    if (N >= 3) {
      const rest = done.map((a, i) => totals[i] - scoreOf(a, id));
      const r = corr(xs, rest);
      rpb = Number.isFinite(r) ? r : null;
    }
    const omitted = done.filter((a) => {
      const r = a.responses[id];
      return r === undefined || r === '' || (Array.isArray(r) && r.every((x) => !x));
    }).length;
    const distractors: DistractorRow[] = [];
    if (q.format === 'mcq' && q.options) {
      const letters = exam.printOrder[q.id] || q.options.map((o) => o.id);
      for (const o of q.options) {
        const count = done.filter((a) => a.responses[id] === o.id).length;
        const uc = done.filter((a) => upper.has(a.id) && a.responses[id] === o.id).length;
        const lc = done.filter((a) => lower.has(a.id) && a.responses[id] === o.id).length;
        const prop = N ? count / N : 0;
        let flag = '';
        if (!o.correct) {
          if (N >= 5 && prop < s.nonfunctionalThreshold) flag = 'Non-functioning (rarely chosen)';
          else if (N >= 4 && uc > lc) flag = 'Attracts high scorers — check for ambiguity';
          else if (count > 0) flag = 'Functioning';
        } else if (N >= 4 && lc > uc) flag = 'Key chosen more by low scorers — verify key';
        distractors.push({ optionId: o.id, letter: String.fromCharCode(65 + Math.max(0, letters.indexOf(o.id))), text: o.text, correct: o.correct, count, prop, upper: uc, lower: lc, flag });
      }
      distractors.sort((a, b) => a.letter.localeCompare(b.letter));
    }
    // recommendation
    let rec: ItemRow['recommendation'] = 'Insufficient data';
    let reason = 'At least two examinees are required for an evidence-based recommendation.';
    if (d !== null && p !== null) {
      const badDistractor = distractors.find((x) => !x.correct && x.flag.startsWith('Attracts'));
      const nonfunc = distractors.filter((x) => !x.correct && x.flag.startsWith('Non-functioning')).length;
      if (d < 0) {
        rec = 'Replace';
        reason = `Negative discrimination (D = ${d.toFixed(2)}): low scorers outperformed high scorers. Verify the key and wording; the item is likely defective.`;
      } else if (d < 0.2 && p < 0.2) {
        rec = 'Replace';
        reason = `Very difficult (p = ${p.toFixed(2)}) and non-discriminating (D = ${d.toFixed(2)}). Check whether the content was taught or the item is flawed.`;
      } else if (d < 0.2 || badDistractor) {
        rec = 'Revise';
        reason = badDistractor
          ? `Distractor ${badDistractor.letter} attracts more high scorers than low scorers — it may be defensible or ambiguous.`
          : `Poor discrimination (D = ${d.toFixed(2)}). Strengthen the stem or replace weak distractors.`;
      } else if (d < 0.3 || p < 0.2 || p > 0.85 || nonfunc > 0) {
        rec = 'Review';
        const r: string[] = [];
        if (d < 0.3) r.push(`marginal discrimination (D = ${d.toFixed(2)})`);
        if (p > 0.85) r.push(`very easy (p = ${p.toFixed(2)})`);
        if (p < 0.2) r.push(`very difficult (p = ${p.toFixed(2)})`);
        if (nonfunc) r.push(`${nonfunc} non-functioning distractor(s)`);
        reason = `Acceptable but ${r.join(', ')}.`;
      } else {
        rec = 'Retain';
        reason = `Good discrimination (D = ${d.toFixed(2)}) with appropriate difficulty (p = ${p.toFixed(2)}).`;
      }
      if (N < 10) reason += ' (Small sample — provisional.)';
    }
    const keyText = q.format === 'mcq' ? (() => {
      const k = q.options?.find((o) => o.correct);
      const letters = exam.printOrder[q.id] || q.options?.map((o) => o.id) || [];
      return k ? `${String.fromCharCode(65 + letters.indexOf(k.id))}. ${k.text}` : '';
    })() : q.format === 'essay' ? `Rubric (${q.points} pts)` : q.answer;
    return {
      qid: id, number: idx + 1, format: q.format, stem: q.stem, key: keyText, dichotomous: isDich(q), n: N, p, pLabel: labelP(p, s), d, dLabel: labelD(d, s), rpb, upperP, lowerP,
      omitted, distractors, recommendation: rec, reason, generationLevel: q.level,
    };
  });

  // reliability
  const dichIds = qids.filter((id) => isDich(qmap.get(id)!));
  let kr20: number | null = null, alpha: number | null = null, sem: number | null = null;
  const k = qids.length;
  const varT = variance(totals);
  if (N >= 2 && k >= 2) {
    if (!(varT > 0)) warnings.push('Total scores have zero variance — reliability cannot be computed.');
    else {
      const itemVars = qids.map((id) => variance(done.map((a) => scoreOf(a, id))));
      alpha = (k / (k - 1)) * (1 - itemVars.reduce((a, b) => a + b, 0) / varT);
      if (dichIds.length >= 2) {
        const dTotals = done.map((a) => dichIds.reduce((t, id) => t + scoreOf(a, id), 0));
        const vD = variance(dTotals);
        if (vD > 0) {
          const pq = dichIds.reduce((t, id) => {
            const p = mean(done.map((a) => scoreOf(a, id)));
            return t + p * (1 - p);
          }, 0);
          kr20 = (dichIds.length / (dichIds.length - 1)) * (1 - pq / vD);
        }
        if (dichIds.length < k) warnings.push(`KR-20 uses the ${dichIds.length} dichotomously scored items only; Cronbach's alpha uses all ${k} items.`);
      } else warnings.push('KR-20 requires at least two dichotomously scored items.');
      const r = dichIds.length === k && kr20 !== null ? kr20 : alpha;
      if (r !== null && r < 1) sem = Math.sqrt(varT) * Math.sqrt(Math.max(0, 1 - r));
      if (alpha !== null && alpha < 0) warnings.push('Negative reliability indicates items are not measuring a common construct or the sample is too small.');
    }
  } else if (k < 2) warnings.push('Reliability requires at least two items.');

  const groupOf = (id: string): 'upper' | 'lower' | 'middle' => (upper.has(id) ? 'upper' : lower.has(id) ? 'lower' : 'middle');
  return {
    items,
    test: {
      n: N, k, kDich: dichIds.length, mean: N ? mean(totals) : null, sd: N >= 2 ? Math.sqrt(varT) : null, min: N ? Math.min(...totals) : null, max: N ? Math.max(...totals) : null,
      maxPossible, kr20, alpha, sem, groupSize: g, warnings,
    },
    examinees: order.map((x) => ({ id: x.a.id, name: x.a.examinee, total: x.t, percent: maxPossible ? x.t / maxPossible : 0, group: groupOf(x.a.id), source: x.a.source })),
  };
}

/** Parse a CSV of examinee responses: Examinee, 1, 2, 3 … (MCQ letters per the printed form; text for others; numbers for essays). */
export function parseResponsesCsv(text: string): { header: string[]; rows: string[][] } {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') q = false;
      else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',' || ch === '\t' || ch === ';') { row.push(cell.trim()); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell.trim());
      if (row.some(Boolean)) rows.push(row);
      row = []; cell = '';
    } else cell += ch;
  }
  row.push(cell.trim());
  if (row.some(Boolean)) rows.push(row);
  return { header: rows[0] || [], rows: rows.slice(1) };
}
