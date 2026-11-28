import { useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../db';
import type { Exam } from '../types';
import { LEVELS } from '../engine/levels';
import { Empty } from '../ui/kit';
import { go } from '../ui/router';
import { fmtDate, pct } from '../lib/util';
import { startQuiz } from './Quiz';

export default function Quizzes() {
  const exams = useLiveQuery(() => db.exams.orderBy('createdAt').reverse().toArray(), [], [] as Exam[]);
  const attempts = useLiveQuery(() => db.attempts.toArray(), [], []);
  const [q, setQ] = useState('');
  const list = exams.filter((e) => !q || e.title.toLowerCase().includes(q.toLowerCase()));
  return (
    <div className="stack">
      <div className="row between">
        <h1>My quizzes</h1>
        <div className="row">
          {exams.length > 5 && <input placeholder="Search quizzes" value={q} onChange={(e) => setQ(e.target.value)} style={{ width: 220 }} />}
          <button className="primary" onClick={() => go('create')}>+ New quiz</button>
        </div>
      </div>
      {!exams.length ? (
        <Empty title="No quizzes yet">
          <a href="#/create">Make your first quiz</a> from a PDF or handout — it takes a few seconds.
        </Empty>
      ) : (
        <div className="quiz-grid">
          {list.map((e) => {
            const ea = attempts.filter((a) => a.examId === e.id);
            const done = ea.filter((a) => a.status === 'submitted');
            const best = done.length ? Math.max(...done.map((a) => a.percent)) : null;
            const open = ea.find((a) => a.status === 'in-progress');
            return (
              <div key={e.id} className="quiz-card">
                <a href={`#/quiz/${e.id}`} className="quiz-card-title">{e.title}</a>
                <div className="tiny dim">{e.questionIds.length} questions · {LEVELS[e.config.level - 1].name} · {fmtDate(e.createdAt)}</div>
                <div className="quiz-card-score">
                  {best === null ? <span className="dim small">Not taken yet</span> : <><span className="small dim">Best</span> <b className={best >= e.config.passingScore / 100 ? 'green' : ''}>{pct(best)}</b> <span className="tiny dim">· taken {done.length}×</span></>}
                </div>
                <div className="row" style={{ gap: 6 }}>
                  {open ? <button className="primary sm" onClick={() => go(`run/${open.id}`)}>Resume</button> : <button className="primary sm" onClick={() => startQuiz(e, 'practice')} disabled={!e.questionIds.length}>Practice</button>}
                  <button className="sm" onClick={() => go(`quiz/${e.id}`)}>Open</button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
