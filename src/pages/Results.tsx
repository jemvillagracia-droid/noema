import { useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../db';
import type { Question } from '../types';
import { overrideScore, essaySuggestion } from '../engine/scoring';
import { FORMAT_LABEL, BLOOM_INFO, levelCode } from '../engine/levels';
import { Empty, Loader, NumberInput, Panel, useUI } from '../ui/kit';
import { SourcePassage } from '../ui/QuestionView';
import { startQuiz } from './Quiz';
import { go } from '../ui/router';
import { LETTERS, fmtDate, fmtDuration, pct } from '../lib/util';

export default function Results({ attemptId }: { attemptId: string }) {
  const { toast } = useUI();
  const a = useLiveQuery(() => db.attempts.get(attemptId), [attemptId]);
  const exam = useLiveQuery(() => (a ? db.exams.get(a.examId) : undefined), [a?.examId]);
  const qs = useLiveQuery(async () => (a ? ((await db.questions.bulkGet(a.order)).filter(Boolean) as Question[]) : []), [a?.order.join()], [] as Question[]);
  const [filter, setFilter] = useState<'all' | 'wrong' | 'flagged' | 'essay'>('all');
  if (a === undefined) return <div className="status-line"><Loader /> Loading results</div>;
  if (!a) return <Empty title="Result not found"><a href="#/quizzes">Back</a></Empty>;
  if (a.status !== 'submitted') return <Empty title="Attempt not submitted"><a href={`#/run/${a.id}`}>Resume</a></Empty>;
  const qmap = new Map(qs.map((q) => [q.id, q]));
  const cfg = exam?.config;
  const practice = a.mode === 'practice';
  const showKey = practice || (cfg ? cfg.showAnswerKey !== 'never' : true);
  const showRat = practice || (cfg?.showRationale ?? true);
  const showSrc = practice || (cfg?.showSources ?? true);
  const pendingEssays = a.order.filter((id) => qmap.get(id)?.format === 'essay' && !a.scores[id]?.override).length;

  const agg = (key: (q: Question) => string, label: (k: string) => string) => {
    const m = new Map<string, { s: number; n: number }>();
    for (const id of a.order) {
      const q = qmap.get(id);
      const sc = a.scores[id];
      if (!q || !sc) continue;
      const k = key(q);
      const e = m.get(k) || { s: 0, n: 0 };
      e.s += sc.max ? sc.score / sc.max : 0;
      e.n++;
      m.set(k, e);
    }
    return [...m.entries()].map(([k, v]) => ({ label: label(k), value: v.s / v.n, n: v.n }));
  };

  const list = a.order.filter((id) => {
    const sc = a.scores[id];
    const q = qmap.get(id);
    if (filter === 'wrong') return sc && sc.score < sc.max;
    if (filter === 'flagged') return a.flags.includes(id) || a.bookmarks.includes(id);
    if (filter === 'essay') return q?.format === 'essay';
    return true;
  });

  return (
    <div className="stack">
      <div className="score-hero">
        <div className={`score-ring ${a.passed ? 'pass' : ''}`} style={{ ['--p' as string]: `${Math.round(a.percent * 100)}` }}>
          <span>{pct(a.percent)}</span>
        </div>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div className="dim small">{a.mode === 'practice' ? 'Practice' : 'Test'} · {fmtDate(a.submittedAt)} · {fmtDuration(a.elapsedSec)}</div>
          <h1 style={{ margin: '2px 0 4px' }}>{a.examTitle}</h1>
          <div className="small">
            <b>{a.total}</b> of {a.max} points
            {cfg && <> · {a.passed ? <span className="green">passed</span> : <span className="dim">passing is {cfg.passingScore}%</span>}</>}
            {pendingEssays > 0 && <span className="amber"> · {pendingEssays} essay score(s) to confirm below</span>}
          </div>
          <div className="row" style={{ marginTop: 12 }}>
            {exam && <button className="primary" onClick={() => startQuiz(exam, a.mode)}>Try again</button>}
            {exam && a.order.some((id) => (a.scores[id]?.score ?? 0) < (a.scores[id]?.max ?? 1)) && <button onClick={() => setFilter('wrong')}>Show my mistakes</button>}
            {exam && <button onClick={() => go(`quiz/${exam.id}`)}>Back to quiz</button>}
          </div>
        </div>
      </div>
      <Panel
        title="Your answers"
        actions={
          <div className="seg">
            {(['all', 'wrong', 'flagged', 'essay'] as const).map((f) => <button key={f} className={`sm ${filter === f ? 'on' : ''}`} onClick={() => setFilter(f)}>{f === 'all' ? 'All' : f === 'wrong' ? 'Wrong only' : f === 'flagged' ? 'Flagged' : 'Essays'}</button>)}
          </div>
        }
      >
        {!showKey && <div className="notice" style={{ marginBottom: 10 }}>The examiner has hidden the answer key for this examination. Only your responses and scores are shown.</div>}
        {list.map((id) => {
          const q = qmap.get(id);
          const sc = a.scores[id];
          if (!q || !sc) return null;
          const i = a.order.indexOf(id);
          const resp = a.responses[id];
          const order = a.optionOrder[id] || q.options?.map((o) => o.id) || [];
          const status = sc.correct === null ? 'violet' : sc.score === sc.max ? 'green' : sc.score > 0 ? 'amber' : 'red';
          return (
            <div key={id} className="qcard">
              <div className="qhead">
                <span className="violet" style={{ fontWeight: 600 }}>{i + 1}.</span>
                <span className={`badge ${status}`}>{sc.correct === null ? 'check score' : sc.score === sc.max ? '✓ correct' : sc.score > 0 ? 'partly correct' : '✗ wrong'} · {sc.score}/{sc.max}</span>
                <span className="badge">{FORMAT_LABEL[q.format]}</span>
                {a.flags.includes(id) && <span className="badge amber">flagged</span>}
                {a.bookmarks.includes(id) && <span className="badge violet">bookmarked</span>}
              </div>
              <div className="stem">{q.stem}</div>
              {q.format === 'mcq' && (
                <ul className="opts">
                  {order.map((oid, k) => {
                    const o = q.options!.find((x) => x.id === oid)!;
                    return (
                      <li key={oid} className={showKey && o.correct ? 'key' : resp === oid && !o.correct ? 'wrong' : ''}>
                        <span className="l">{LETTERS[k]}.</span>
                        <span>{o.text}{resp === oid && <span className="badge" style={{ marginLeft: 8 }}>your answer</span>}{showRat && (resp === oid || o.correct) && <div className="tiny dim">{o.rationale}</div>}</span>
                      </li>
                    );
                  })}
                </ul>
              )}
              {q.format !== 'mcq' && (
                <div className="stack small" style={{ marginTop: 8 }}>
                  <div><span className="dimmer">Your answer: </span><span className="pre">{Array.isArray(resp) ? resp.map((r, k) => `(${k + 1}) ${r || '—'}`).join('  ') : resp || <i className="dimmer">no response</i>}</span></div>
                  {showKey && q.format === 'fib' && <div className="green">Answer: {q.blanks!.map((b, k) => `(${k + 1}) ${b.answer}`).join('  ')}</div>}
                  {showKey && q.format === 'identification' && <div className="green">Answer: {q.answer}{q.alternatives?.length ? <span className="dim"> (also: {q.alternatives.join(', ')})</span> : null}</div>}
                  {sc.correct && sc.matchedBy && !['exact', 'reviewer'].includes(sc.matchedBy) && q.format !== 'essay' && <div className="tiny dimmer">Accepted ({sc.matchedBy})</div>}
                  {(q.format === 'identification' || q.format === 'fib') && sc.score < sc.max && (
                    <div className="row">
                      <button className="xs" onClick={async () => (await overrideScore(a.id, id, sc.max, { acceptAnswer: q.format === 'identification' }), toast('SCORE UPDATED', q.format === 'identification' ? 'Answer accepted and added as an alternative.' : 'Full credit awarded.', 'ok'))}>Accept as correct</button>
                      <span className="tiny dimmer">Use when your answer is a reasonable equivalent of the key.</span>
                    </div>
                  )}
                  {q.format === 'essay' && <EssayScore q={q} attemptId={a.id} response={String(resp || '')} score={sc.score} confirmed={!!sc.override} showKey={showKey} />}
                </div>
              )}
              {showRat && <div className="small dim pre" style={{ marginTop: 8 }}>{q.explanation}</div>}
              {showSrc && <details><summary>Where this is in the book</summary><div>{q.sources.slice(0, 3).map((s, k) => <SourcePassage key={k} src={s} />)}</div></details>}
            </div>
          );
        })}
      </Panel>
    </div>
  );
}

function EssayScore({ q, attemptId, response, score, confirmed, showKey }: { q: Question; attemptId: string; response: string; score: number; confirmed: boolean; showKey: boolean }) {
  const [v, setV] = useState(score);
  const sug = essaySuggestion(q, response);
  return (
    <div style={{ border: '1px solid var(--line)', padding: 10 }}>
      <div className="row between">
        <h4>Rubric scoring</h4>
        <span className={`badge ${confirmed ? 'green' : 'amber'}`}>{confirmed ? 'confirmed' : 'provisional'}</span>
      </div>
      <table className="t" style={{ marginTop: 6 }}>
        <thead><tr><th>Criterion</th><th>Description</th><th className="num">Max</th></tr></thead>
        <tbody>{(q.rubric || []).map((r) => <tr key={r.id}><td>{r.name}</td><td className="small">{r.description}</td><td className="num">{r.points}</td></tr>)}</tbody>
      </table>
      <div className="small" style={{ marginTop: 6 }}>
        Essential concepts detected: {sug.found.length ? <span className="green">{sug.found.join(', ')}</span> : <span className="dimmer">none</span>}
        {sug.missing.length > 0 && <> · missing: <span className="amber">{sug.missing.join(', ')}</span></>}
      </div>
      {showKey && <details><summary>Model response</summary><div className="small">{q.modelAnswer}</div></details>}
      <div className="row" style={{ marginTop: 8 }}>
        <span className="mono tiny dimmer">SCORE</span>
        <NumberInput value={v} min={0} max={q.points} onChange={setV} style={{ width: 90 }} />
        <span className="dim">/ {q.points}</span>
        <button className="xs primary" onClick={() => overrideScore(attemptId, q.id, v)}>Confirm score</button>
        <span className="tiny dimmer">Suggested {sug.score} from concept coverage — use the rubric for the final judgment.</span>
      </div>
    </div>
  );
}
