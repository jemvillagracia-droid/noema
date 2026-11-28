import { useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../db';
import type { Exam, ExamMode, Question } from '../types';
import { generateExam, regenerateOne, setExamQuestions } from '../engine/generate';
import { BLOOM_INFO, FORMAT_LABEL, LEVELS } from '../engine/levels';
import { startAttempt } from '../engine/scoring';
import { Empty, Loader, useUI } from '../ui/kit';
import { QuestionEditor, SourcePassage } from '../ui/QuestionView';
import { ExamExports } from '../ui/ExportMenu';
import { go, type Route } from '../ui/router';
import { LETTERS, fmtDate, pct } from '../lib/util';

export async function startQuiz(exam: Exam, mode: ExamMode) {
  let name = 'Me';
  try {
    name = localStorage.getItem('noema-examinee') || 'Me';
  } catch {
    /* ignore */
  }
  const a = await startAttempt(exam, mode, name);
  go(`run/${a.id}`);
}

export default function Quiz({ route }: { route: Route }) {
  const id = route.path[1];
  const { toast, confirm } = useUI();
  const exam = useLiveQuery(() => db.exams.get(id), [id]);
  const qs = useLiveQuery(async () => (exam ? ((await db.questions.bulkGet(exam.questionIds)).filter(Boolean) as Question[]) : []), [exam?.questionIds.join(), exam?.updatedAt], [] as Question[]);
  const attempts = useLiveQuery(() => db.attempts.where('examId').equals(id).toArray(), [id], []);
  const [showAnswers, setShowAnswers] = useState(true);
  const [editing, setEditing] = useState<Question | null>(null);
  const [working, setWorking] = useState('');
  const [short, setShort] = useState(Number(route.query.get('short') || 0));
  const [editTitle, setEditTitle] = useState(false);

  if (exam === undefined) return <div className="status-line"><Loader /> Loading…</div>;
  if (!exam) return <Empty title="Quiz not found"><a href="#/quizzes">See all quizzes</a></Empty>;
  const done = attempts.filter((a) => a.status === 'submitted').sort((a, b) => (b.submittedAt || 0) - (a.submittedAt || 0));
  const open = attempts.find((a) => a.status === 'in-progress');
  const counts = (['mcq', 'identification', 'fib', 'essay'] as const).map((f) => [f, qs.filter((q) => q.format === f).length] as const).filter(([, n]) => n);

  const remove = async (q: Question) => {
    await setExamQuestions(exam.id, exam.questionIds.filter((x) => x !== q.id));
    await db.questions.delete(q.id);
  };
  const replace = async (q: Question) => {
    setWorking(q.id);
    try {
      const n = await regenerateOne(exam.config, q, new Set(qs.map((x) => x.hash)));
      if (!n) return toast('', 'No different question could be made for this spot. You can edit or delete it instead.', 'error');
      await db.questions.put(n);
      await setExamQuestions(exam.id, exam.questionIds.map((x) => (x === q.id ? n.id : x)));
      await db.questions.delete(q.id);
    } finally {
      setWorking('');
    }
  };
  const addMore = async (n: number) => {
    setWorking('more');
    try {
      const main = (counts.sort((a, b) => b[1] - a[1])[0]?.[0] || 'mcq') as keyof Exam['config']['formats'];
      const res = await generateExam({ ...exam.config, formats: { mcq: 0, identification: 0, fib: 0, essay: 0, [main]: n }, reuseBank: false });
      const fresh = res.questions.filter((x) => !qs.some((q) => q.hash === x.hash));
      if (!fresh.length) return toast('', 'No new questions left in this material — try selecting more chapters for a new quiz.', 'error');
      await db.questions.bulkPut(fresh);
      await setExamQuestions(exam.id, [...exam.questionIds, ...fresh.map((x) => x.id)]);
      toast('', `Added ${fresh.length} question(s).`, 'ok');
    } finally {
      setWorking('');
    }
  };

  return (
    <div className="quiz-page">
      <div className="quiz-head">
        <div style={{ minWidth: 0, flex: 1 }}>
          {editTitle ? (
            <input className="title-input" autoFocus defaultValue={exam.title} onBlur={async (e) => (await db.exams.update(exam.id, { title: e.target.value.trim() || exam.title, config: { ...exam.config, title: e.target.value.trim() || exam.title } }), setEditTitle(false))} onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()} />
          ) : (
            <h1 onClick={() => setEditTitle(true)} title="Click to rename" className="editable">{exam.title} <span className="pen" aria-hidden="true">✎</span></h1>
          )}
          <div className="dim small" style={{ marginTop: 4 }}>
            {qs.length} questions · {counts.map(([f, n]) => `${n} ${FORMAT_LABEL[f].toLowerCase()}`).join(', ')} · {LEVELS[exam.config.level - 1].name}
            {exam.config.timeLimitMin ? ` · ${exam.config.timeLimitMin} min` : ''} · made {fmtDate(exam.createdAt)}
          </div>
        </div>
        <div className="quiz-actions">
          {open ? <button className="primary big-btn" onClick={() => go(`run/${open.id}`)}>Resume</button> : <button className="primary big-btn" onClick={() => startQuiz(exam, 'practice')} disabled={!qs.length}>▶ Practice</button>}
          <button className="big-btn" onClick={() => startQuiz(exam, exam.config.level === 6 ? 'top1' : 'simulation')} disabled={!qs.length} title="Answers shown at the end">Take as test</button>
        </div>
      </div>

      {short > 0 && (
        <div className="notice row between">
          <span>Made {qs.length} of {qs.length + short} questions — the selected pages don’t contain enough clearly stated material for more. NOEMA never invents questions.</span>
          <button className="xs ghost" onClick={() => setShort(0)}>Dismiss</button>
        </div>
      )}

      <div className="quiz-layout">
        <div>
          <div className="row between" style={{ marginBottom: 10 }}>
            <label className="check"><input type="checkbox" checked={showAnswers} onChange={(e) => setShowAnswers(e.target.checked)} /> Show answers</label>
            <span className="tiny dim">Choices are shuffled when the quiz is taken.</span>
          </div>
          {qs.map((q, i) => {
            const order = exam.printOrder[q.id] || q.options?.map((o) => o.id) || [];
            return (
              <article key={q.id} className="qitem">
                <div className="qitem-head">
                  <span className="qnum">{i + 1}</span>
                  <span className="badge">{FORMAT_LABEL[q.format]}</span>
                  <span className="badge violet" title={BLOOM_INFO[q.bloom].desc}>{BLOOM_INFO[q.bloom].label}</span>
                  <span className="qitem-tools">
                    <button className="icon-btn" title="Edit" aria-label="Edit question" onClick={() => setEditing(q)}>✎</button>
                    <button className="icon-btn" title="Replace with a different question" aria-label="Replace question" disabled={!!working} onClick={() => replace(q)}>{working === q.id ? <Loader /> : '↻'}</button>
                    <button className="icon-btn danger" title="Delete" aria-label="Delete question" onClick={async () => (await confirm('Delete question', 'Remove this question from the quiz?', 'Delete', true)) && remove(q)}>🗑</button>
                  </span>
                </div>
                <div className="qstem">{q.stem}</div>
                {q.format === 'mcq' && (
                  <ol className="qopts">
                    {order.map((oid, k) => {
                      const o = q.options!.find((x) => x.id === oid);
                      if (!o) return null;
                      return <li key={oid} className={showAnswers && o.correct ? 'key' : ''}><span className="l">{LETTERS[k]}</span>{o.text}</li>;
                    })}
                  </ol>
                )}
                {showAnswers && q.format !== 'mcq' && (
                  <div className="qanswer">
                    <b>Answer:</b> {q.format === 'fib' ? q.blanks!.map((b, k) => `(${k + 1}) ${b.answer}`).join('   ') : q.format === 'essay' ? q.modelAnswer : q.answer}
                    {q.format === 'identification' && q.alternatives?.length ? <span className="dim"> (also accepted: {q.alternatives.join(', ')})</span> : null}
                  </div>
                )}
                {showAnswers && (
                  <details className="why">
                    <summary>Explanation &amp; source</summary>
                    <div className="small">
                      <div className="pre" style={{ marginBottom: 6 }}>{q.explanation}</div>
                      {q.format === 'essay' && q.rubric && <div className="dim">Rubric: {q.rubric.map((r) => `${r.name} (${r.points})`).join(' · ')}</div>}
                      {q.sources.slice(0, 2).map((s, k) => <SourcePassage key={k} src={s} />)}
                    </div>
                  </details>
                )}
              </article>
            );
          })}
          <div className="row" style={{ marginTop: 14 }}>
            <button disabled={!!working} onClick={() => addMore(5)}>{working === 'more' ? <><Loader /> Adding…</> : '+ Add 5 more questions'}</button>
          </div>
        </div>
        <aside className="quiz-side">
          <div className="side-card">
            <h3>Print</h3>
            <ExamExports exam={exam} />
          </div>
          <div className="side-card">
            <h3>Scores</h3>
            {done.length ? (
              <div className="col" style={{ gap: 6 }}>
                {done.slice(0, 8).map((a) => (
                  <a key={a.id} href={`#/results/${a.id}`} className="score-row">
                    <span>{fmtDate(a.submittedAt)}<span className="tiny dim"> · {a.mode === 'practice' ? 'practice' : 'test'}</span></span>
                    <b className={a.passed ? 'green' : ''}>{pct(a.percent)}</b>
                  </a>
                ))}
              </div>
            ) : (
              <div className="dim small">Not taken yet.</div>
            )}
          </div>
          <button className="ghost danger-text" onClick={async () => {
            if (!(await confirm('Delete quiz', `Delete “${exam.title}” and its scores?`, 'Delete', true))) return;
            await db.attempts.where('examId').equals(exam.id).delete();
            await db.questions.bulkDelete(exam.questionIds);
            await db.exams.delete(exam.id);
            go('quizzes');
          }}>Delete this quiz</button>
        </aside>
      </div>
      {editing && <QuestionEditor q={editing} onClose={() => setEditing(null)} onSave={async (q) => (await db.questions.put(q), await db.exams.update(exam.id, { updatedAt: Date.now() }), setEditing(null))} />}
    </div>
  );
}
