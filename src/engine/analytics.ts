// Learning analytics derived from actual examination results.
import type { Attempt, Bloom, DocRecord, Level, Question, Scope } from '../types';
import { nodePathTitles } from '../ingest/structure';

export interface Bucket { key: string; label: string; correct: number; total: number; acc: number }
export interface Recommendation { title: string; detail: string; concepts: string[]; scope: Scope | null; acc: number }

export interface Performance {
  attempts: Attempt[];
  count: number;
  avg: number | null;
  high: number | null;
  low: number | null;
  trend: { at: number; percent: number; title: string; mode: string }[];
  byChapter: Bucket[];
  byTopic: Bucket[];
  byLevel: Bucket[];
  byBloom: Bucket[];
  byFormat: Bucket[];
  missedConcepts: Bucket[];
  missedQuestions: { q: Question; wrong: number; total: number }[];
  recommendations: Recommendation[];
}

function add(map: Map<string, Bucket>, key: string, label: string, ok: number) {
  const b = map.get(key) || { key, label, correct: 0, total: 0, acc: 0 };
  b.correct += ok;
  b.total += 1;
  map.set(key, b);
}
const finish = (m: Map<string, Bucket>) => [...m.values()].map((b) => ({ ...b, acc: b.total ? b.correct / b.total : 0 }));

export function performance(attempts: Attempt[], questions: Map<string, Question>, docs: Map<string, DocRecord>): Performance {
  const done = attempts.filter((a) => a.status === 'submitted').sort((a, b) => (a.submittedAt || 0) - (b.submittedAt || 0));
  const ch = new Map<string, Bucket>(), topic = new Map<string, Bucket>(), lvl = new Map<string, Bucket>(), bl = new Map<string, Bucket>(), fm = new Map<string, Bucket>();
  const qWrong = new Map<string, { wrong: number; total: number }>();
  const chScope = new Map<string, Scope>();
  const chConceptsMissed = new Map<string, Map<string, number>>();
  for (const a of done) {
    for (const id of a.order) {
      const q = questions.get(id);
      const s = a.scores[id];
      if (!q || !s) continue;
      const ok = s.max ? s.score / s.max : 0;
      const src = q.sources[0];
      const d = src ? docs.get(src.docId) : undefined;
      const titles = d && src ? nodePathTitles(d.toc, src.nodeIds) : { chapter: src?.chapter || 'Unlocated', section: '' };
      const chKey = `${src?.docId}|${src?.nodeIds[0] || ''}`;
      add(ch, chKey, `${titles.chapter || 'Unlocated'}${d ? ` — ${d.title}` : ''}`, ok);
      if (src && !chScope.has(chKey)) chScope.set(chKey, { docId: src.docId, nodeIds: src.nodeIds[0] ? [src.nodeIds[0]] : [] });
      add(topic, q.conceptTested.toLowerCase(), q.conceptTested, ok);
      add(lvl, String(q.level), `Level ${q.level}`, ok);
      add(bl, q.bloom, q.bloom, ok);
      add(fm, q.format, q.format, ok);
      const w = qWrong.get(id) || { wrong: 0, total: 0 };
      w.total++;
      if (ok < 1) w.wrong++;
      qWrong.set(id, w);
      if (ok < 1) {
        const m = chConceptsMissed.get(chKey) || new Map<string, number>();
        m.set(q.conceptTested, (m.get(q.conceptTested) || 0) + 1);
        chConceptsMissed.set(chKey, m);
      }
    }
  }
  const byChapter = finish(ch).sort((a, b) => a.acc - b.acc);
  const byTopic = finish(topic);
  const missedConcepts = byTopic.filter((b) => b.correct < b.total).sort((a, b) => b.total - b.correct - (a.total - a.correct) || a.acc - b.acc).slice(0, 15);
  const missedQuestions = [...qWrong.entries()]
    .filter(([, v]) => v.wrong > 0)
    .map(([id, v]) => ({ q: questions.get(id)!, ...v }))
    .sort((a, b) => b.wrong - a.wrong || b.wrong / b.total - a.wrong / a.total)
    .slice(0, 12);
  const recommendations: Recommendation[] = byChapter
    .filter((b) => b.total >= 3 && b.acc < 0.7)
    .slice(0, 5)
    .map((b) => {
      const concepts = [...(chConceptsMissed.get(b.key) || new Map()).entries()].sort((x, y) => y[1] - x[1]).map(([c]) => c).slice(0, 6);
      const severity = b.acc < 0.4 ? 'Review first' : 'Review';
      return {
        title: `${severity}: ${b.label}`,
        detail: `You got ${(b.acc * 100).toFixed(0)}% of ${b.total} questions right here. Re-read this chapter (especially the topics below), then practice it.`,
        concepts, scope: chScope.get(b.key) || null, acc: b.acc,
      };
    });
  const pcts = done.map((a) => a.percent);
  return {
    attempts: done, count: done.length, avg: pcts.length ? pcts.reduce((a, b) => a + b, 0) / pcts.length : null, high: pcts.length ? Math.max(...pcts) : null, low: pcts.length ? Math.min(...pcts) : null,
    trend: done.map((a) => ({ at: a.submittedAt || a.startedAt, percent: a.percent, title: a.examTitle, mode: a.mode })),
    byChapter, byTopic, byLevel: finish(lvl).sort((a, b) => Number(a.key) - Number(b.key)),
    byBloom: (['remember', 'understand', 'apply', 'analyze', 'evaluate', 'create'] as Bloom[]).map((b) => finish(bl).find((x) => x.key === b)).filter(Boolean) as Bucket[],
    byFormat: finish(fm), missedConcepts, missedQuestions, recommendations,
  };
}
export type { Level };
