import { db, getSettings } from '../db';
import type { Attempt, Exam, ExamMode, ItemScore, Question, Settings } from '../types';
import { normAnswer, stem as porter, tokenize, containsTerm } from '../lib/nlp';
import { makeRng, similarityRatio, uid } from '../lib/util';

export function answerMatches(response: string, expected: string, alternatives: string[] = [], fuzzy = 0.85): { ok: boolean; by: string } {
  const r = normAnswer(response);
  if (!r) return { ok: false, by: 'blank' };
  const candidates = [expected, ...alternatives].filter(Boolean);
  for (const c of candidates) if (normAnswer(c) === r) return { ok: true, by: c === expected ? 'exact' : 'accepted alternative' };
  const key = (s: string) => tokenize(normAnswer(s)).map(porter).join(' ');
  for (const c of candidates) if (key(c) && key(c) === key(r)) return { ok: true, by: 'word-form variant' };
  for (const c of candidates) {
    const n = normAnswer(c);
    if (n.length >= 5 && similarityRatio(n, r) >= fuzzy) return { ok: true, by: 'minor spelling variation' };
  }
  return { ok: false, by: 'no match' };
}

/** Suggested essay score: share of essential concepts present (teacher review finalizes). */
export function essaySuggestion(q: Question, response: string): { score: number; found: string[]; missing: string[] } {
  const ess = q.essentialConcepts || [];
  if (!response.trim() || !ess.length) return { score: 0, found: [], missing: ess };
  const found = ess.filter((e) => containsTerm(response, e) || tokenize(e).filter((w) => w.length > 3).every((w) => tokenize(response).map(porter).includes(porter(w))));
  const missing = ess.filter((e) => !found.includes(e));
  const words = tokenize(response).length;
  const lengthFactor = Math.min(1, words / 60);
  const score = Math.round(q.points * (found.length / ess.length) * (0.6 + 0.4 * lengthFactor));
  return { score, found, missing };
}

export function scoreItem(q: Question, response: string | string[] | undefined, settings: Settings): ItemScore {
  const max = q.format === 'fib' ? q.blanks?.length || 1 : q.points;
  if (response === undefined || response === '' || (Array.isArray(response) && response.every((x) => !x))) {
    return { score: 0, max, correct: q.format === 'essay' ? null : false, matchedBy: 'omitted' };
  }
  switch (q.format) {
    case 'mcq': {
      const opt = q.options?.find((o) => o.id === response);
      return { score: opt?.correct ? max : 0, max, correct: !!opt?.correct };
    }
    case 'fib': {
      const arr = Array.isArray(response) ? response : [response];
      let s = 0;
      const by: string[] = [];
      (q.blanks || []).forEach((b, i) => {
        const m = answerMatches(arr[i] || '', b.answer, b.alternatives, settings.fuzzyThreshold);
        if (m.ok) s++;
        by.push(m.by);
      });
      return { score: s, max, correct: s === max, matchedBy: by.join('; ') };
    }
    case 'identification': {
      const m = answerMatches(String(response), q.answer, q.alternatives, settings.fuzzyThreshold);
      return { score: m.ok ? max : 0, max, correct: m.ok, matchedBy: m.by };
    }
    case 'essay': {
      const sug = essaySuggestion(q, String(response));
      return { score: sug.score, max, correct: null, matchedBy: `provisional — ${sug.found.length}/${(q.essentialConcepts || []).length} essential concepts detected` };
    }
  }
}

export function totals(attempt: Attempt, exam: Exam): Pick<Attempt, 'total' | 'max' | 'percent' | 'passed'> {
  let total = 0, max = 0;
  for (const id of attempt.order) {
    const s = attempt.scores[id];
    if (!s) continue;
    total += s.score;
    max += s.max;
  }
  const percent = max ? total / max : 0;
  return { total, max, percent, passed: max ? percent * 100 >= exam.config.passingScore : null };
}

export async function attemptsUsed(examId: string, examinee: string) {
  return (await db.attempts.where('examId').equals(examId).toArray()).filter((a) => a.examinee === examinee && a.source === 'app').length;
}

export async function startAttempt(exam: Exam, mode: ExamMode, examinee: string, presentation?: 'single' | 'all'): Promise<Attempt> {
  const settings = await getSettings();
  const rng = makeRng((Date.now() ^ Math.floor(Math.random() * 1e9)) & 0x7fffffff);
  const qs = (await db.questions.bulkGet(exam.questionIds)).filter(Boolean) as Question[];
  const strict = mode === 'top1';
  const order = exam.config.shuffleQuestions || strict ? rng.shuffle(qs.map((q) => q.id)) : qs.map((q) => q.id);
  const optionOrder: Record<string, string[]> = {};
  for (const q of qs) {
    if (q.format !== 'mcq' || !q.options) continue;
    optionOrder[q.id] = exam.config.shuffleOptions || strict ? rng.shuffle(q.options.map((o) => o.id)) : exam.printOrder[q.id] || q.options.map((o) => o.id);
  }
  const timeLimitSec = strict ? Math.max(exam.config.timeLimitMin * 60 || 0, 0) || qs.length * settings.top1SecondsPerItem : exam.config.timeLimitMin * 60;
  const a: Attempt = {
    id: uid('att'), examId: exam.id, examTitle: exam.title, examinee: examinee.trim() || 'Examinee', mode, source: 'app', startedAt: Date.now(), submittedAt: null,
    timeLimitSec: mode === 'practice' && !exam.config.timeLimitMin ? 0 : timeLimitSec, elapsedSec: 0, order, optionOrder, responses: {}, flags: [], bookmarks: [], revealed: [],
    scores: {}, total: 0, max: 0, percent: 0, passed: null, status: 'in-progress', current: 0,
  };
  void presentation;
  await db.attempts.put(a);
  return a;
}

export async function submitAttempt(attemptId: string): Promise<Attempt> {
  const settings = await getSettings();
  const a = (await db.attempts.get(attemptId))!;
  const exam = (await db.exams.get(a.examId))!;
  const qs = (await db.questions.bulkGet(a.order)).filter(Boolean) as Question[];
  const scores: Record<string, ItemScore> = {};
  for (const q of qs) scores[q.id] = a.scores[q.id]?.override ? a.scores[q.id] : scoreItem(q, a.responses[q.id], settings);
  const next: Attempt = { ...a, scores, status: 'submitted', submittedAt: a.submittedAt || Date.now() };
  Object.assign(next, totals(next, exam));
  await db.attempts.put(next);
  return next;
}

/** Manual override (essay scoring, accepting an alternative answer). */
export async function overrideScore(attemptId: string, qid: string, score: number, opts: { acceptAnswer?: boolean } = {}) {
  const a = (await db.attempts.get(attemptId))!;
  const exam = (await db.exams.get(a.examId))!;
  const prev = a.scores[qid];
  const max = prev?.max ?? 1;
  const s = Math.max(0, Math.min(max, score));
  a.scores[qid] = { score: s, max, correct: max === 1 ? s === 1 : s >= max * 0.5, matchedBy: 'reviewer', override: true };
  Object.assign(a, totals(a, exam));
  await db.attempts.put(a);
  if (opts.acceptAnswer) {
    const q = await db.questions.get(qid);
    const resp = a.responses[qid];
    if (q && typeof resp === 'string' && resp.trim() && q.format === 'identification') {
      await db.questions.update(qid, { alternatives: Array.from(new Set([...(q.alternatives || []), resp.trim()])), updatedAt: Date.now() });
    }
  }
}

/** Import externally administered responses (e.g. a paper exam) as examinee records for item analysis. */
export async function importResponses(exam: Exam, header: string[], rows: string[][]): Promise<{ imported: number; errors: string[] }> {
  const settings = await getSettings();
  const qs = (await db.questions.bulkGet(exam.questionIds)).filter(Boolean) as Question[];
  const errors: string[] = [];
  // header: first column examinee; remaining columns item numbers (1-based) or blank → positional
  const colToQ = header.slice(1).map((h, i) => {
    const n = parseInt(h.replace(/^(item|q|#)\s*/i, ''), 10);
    return qs[(Number.isFinite(n) ? n : i + 1) - 1];
  });
  let imported = 0;
  for (const [ri, r] of rows.entries()) {
    const name = r[0] || `Examinee ${ri + 1}`;
    const responses: Attempt['responses'] = {};
    const scores: Attempt['scores'] = {};
    colToQ.forEach((q, ci) => {
      if (!q) return;
      const raw = (r[ci + 1] || '').trim();
      if (q.format === 'mcq') {
        const order = exam.printOrder[q.id] || q.options!.map((o) => o.id);
        const idx = raw ? raw.toUpperCase().charCodeAt(0) - 65 : -1;
        if (raw && (idx < 0 || idx >= order.length)) errors.push(`Row ${ri + 2}, item ${ci + 1}: “${raw}” is not a valid option letter.`);
        if (idx >= 0 && idx < order.length) responses[q.id] = order[idx];
      } else if (q.format === 'fib') responses[q.id] = raw.split('|').map((x) => x.trim());
      else if (q.format === 'essay') {
        const v = parseFloat(raw);
        responses[q.id] = raw ? `[imported score ${raw}]` : '';
        if (Number.isFinite(v)) scores[q.id] = { score: Math.max(0, Math.min(q.points, v)), max: q.points, correct: v >= q.points * 0.5, matchedBy: 'imported', override: true };
      } else responses[q.id] = raw;
    });
    for (const q of qs) if (!scores[q.id]) scores[q.id] = scoreItem(q, responses[q.id], settings);
    const a: Attempt = {
      id: uid('att'), examId: exam.id, examTitle: exam.title, examinee: name, mode: 'simulation', source: 'import', startedAt: Date.now(), submittedAt: Date.now(), timeLimitSec: 0,
      elapsedSec: 0, order: qs.map((q) => q.id), optionOrder: {}, responses, flags: [], bookmarks: [], revealed: [], scores, total: 0, max: 0, percent: 0, passed: null, status: 'submitted', current: 0,
    };
    Object.assign(a, totals(a, exam));
    await db.attempts.put(a);
    imported++;
  }
  return { imported, errors: errors.slice(0, 20) };
}
