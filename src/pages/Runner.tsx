import { useEffect, useMemo, useRef, useState } from 'react';
import { db, getSettings, logActivity } from '../db';
import type { Attempt, Exam, Question, Settings } from '../types';
import { scoreItem, submitAttempt } from '../engine/scoring';
import { FORMAT_LABEL } from '../engine/levels';
import { Bar, Empty, Loader, Panel, Seg, useUI } from '../ui/kit';
import { SourcePassage } from '../ui/QuestionView';
import { go } from '../ui/router';
import { LETTERS, fmtDuration } from '../lib/util';

export default function Runner({ attemptId, view }: { attemptId: string; view: 'single' | 'all' | null }) {
  const { confirm, toast } = useUI();
  const [a, setA] = useState<Attempt | null>(null);
  const [exam, setExam] = useState<Exam | null>(null);
  const [qs, setQs] = useState<Map<string, Question>>(new Map());
  const [settings, setSettings] = useState<Settings | null>(null);
  const [mode, setMode] = useState<'single' | 'all'>(view || 'single');
  const [missing, setMissing] = useState(false);
  const elapsed = useRef(0);
  const [tick, setTick] = useState(0);
  const submitting = useRef(false);
  const aRef = useRef<Attempt | null>(null);

  useEffect(() => {
    (async () => {
      const at = await db.attempts.get(attemptId);
      if (!at) return setMissing(true);
      if (at.status === 'submitted') return go(`results/${at.id}`);
      const ex = await db.exams.get(at.examId);
      const list = (await db.questions.bulkGet(at.order)).filter(Boolean) as Question[];
      elapsed.current = at.elapsedSec;
      setSettings(await getSettings());
      setExam(ex || null);
      setQs(new Map(list.map((q) => [q.id, q])));
      aRef.current = at;
      setA(at);
      if (!view) {
        try {
          const v = localStorage.getItem('noema-presentation');
          if (v === 'all' || v === 'single') setMode(v);
        } catch {
          /* ignore */
        }
      }
    })();
  }, [attemptId]);

  const persist = (next: Attempt) => {
    aRef.current = next;
    setA(next);
    void db.attempts.put({ ...next, elapsedSec: elapsed.current });
  };

  const submit = async (auto = false) => {
    const a = aRef.current;
    if (!a || submitting.current) return;
    if (!auto) {
      const unanswered = a.order.filter((id) => !answered(a.responses[id])).length;
      const ok = await confirm('Submit quiz', <>Submit now?{unanswered ? <> <b className="amber">{unanswered} item(s) unanswered.</b></> : ' All items answered.'}{a.flags.length ? ` ${a.flags.length} flagged item(s).` : ''}</>, 'Submit');
      if (!ok) return;
    }
    submitting.current = true;
    await db.attempts.put({ ...a, elapsedSec: elapsed.current });
    const done = await submitAttempt(a.id);
    await logActivity('COGNITIVE EVALUATION COMPLETE', `${done.examinee}: ${Math.round(done.percent * 100)}% on “${done.examTitle}”${auto ? ' (time expired)' : ''}`, 'ok');
    if (auto) toast('', 'Time is up — your quiz was submitted.', 'error');
    go(`results/${a.id}`);
  };

  // timer
  useEffect(() => {
    if (!a) return;
    const iv = setInterval(() => {
      elapsed.current += 1;
      setTick((t) => t + 1);
      if (elapsed.current % 5 === 0) void db.attempts.update(a.id, { elapsedSec: elapsed.current });
      if (a.timeLimitSec && elapsed.current >= a.timeLimitSec) void submit(true);
    }, 1000);
    const save = () => void db.attempts.update(a.id, { elapsedSec: elapsed.current });
    window.addEventListener('pagehide', save);
    return () => {
      clearInterval(iv);
      window.removeEventListener('pagehide', save);
      save();
    };
  }, [a?.id]);

  const remaining = a?.timeLimitSec ? Math.max(0, a.timeLimitSec - elapsed.current) : null;
  void tick;
  const answeredCount = useMemo(() => (a ? a.order.filter((id) => answered(a.responses[id])).length : 0), [a]);

  const keyRef = useRef<(e: KeyboardEvent) => void>(() => undefined);
  useEffect(() => {
    const h = (e: KeyboardEvent) => keyRef.current(e);
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, []);
  if (missing) return <Empty title="Quiz session not found"><a href="#/quizzes">Back to my quizzes</a></Empty>;
  if (!a || !exam || !settings) return <div className="status-line"><Loader /> INITIALIZING EXAMINATION</div>;
  const strict = a.mode === 'top1';
  const practice = a.mode === 'practice';
  const cur = Math.min(a.current, a.order.length - 1);
  const setResp = (qid: string, v: string | string[]) => {
    if (a.revealed.includes(qid)) return;
    persist({ ...a, responses: { ...a.responses, [qid]: v } });
  };
  const toggle = (key: 'flags' | 'bookmarks', qid: string) => persist({ ...a, [key]: a[key].includes(qid) ? a[key].filter((x) => x !== qid) : [...a[key], qid] });
  const goto = (i: number) => persist({ ...a, current: Math.max(0, Math.min(a.order.length - 1, i)) });
  // keyboard: A–E / 1–5 choose · Enter checks (practice) or moves on · ← → navigate
  keyRef.current = (e: KeyboardEvent) => {
    const t = e.target as HTMLElement;
    if (mode !== 'single' || document.querySelector('.modal') || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || e.ctrlKey || e.metaKey || e.altKey) return;
    const qid = a.order[cur];
    const q = qs.get(qid);
    if (!q) return;
    const k = e.key.toLowerCase();
    if (q.format === 'mcq') {
      const order = a.optionOrder[qid] || q.options!.map((o) => o.id);
      const idx = /^[1-5]$/.test(k) ? Number(k) - 1 : /^[a-e]$/.test(k) ? k.charCodeAt(0) - 97 : -1;
      if (idx >= 0 && idx < order.length) return void (e.preventDefault(), setResp(qid, order[idx]));
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      if (practice && !a.revealed.includes(qid) && answered(a.responses[qid])) return persist({ ...a, revealed: [...a.revealed, qid] });
      if (cur < a.order.length - 1) return goto(cur + 1);
      return void submit();
    }
    if (e.key === 'ArrowRight') goto(cur + 1);
    if (e.key === 'ArrowLeft') goto(cur - 1);
  };

  const renderQ = (qid: string, i: number) => {
    const q = qs.get(qid);
    if (!q) return <div key={qid} className="dimmer">Item removed from the archive.</div>;
    const resp = a.responses[qid];
    const revealed = practice && a.revealed.includes(qid);
    const sc = revealed ? scoreItem(q, resp, settings) : null;
    const order = a.optionOrder[qid] || q.options?.map((o) => o.id) || [];
    return (
      <div key={qid} className={mode === 'all' ? 'qcard' : ''}>
        <div className="row between" style={{ marginBottom: 8 }}>
          <span className="row" style={{ gap: 6 }}>
            <span className="violet" style={{ fontWeight: 600 }}>Question {i + 1}</span>
            <span className="badge">{FORMAT_LABEL[q.format]}</span>
            {q.format !== 'mcq' && <span className="badge">{q.format === 'fib' ? q.blanks?.length || 1 : q.points} pt</span>}
          </span>
          <span className="row" style={{ gap: 4 }}>
            <button className={`xs ${a.bookmarks.includes(qid) ? 'on' : ''}`} onClick={() => toggle('bookmarks', qid)} title="Bookmark for review">{a.bookmarks.includes(qid) ? '★ Bookmarked' : '☆ Bookmark'}</button>
            <button className={`xs ${a.flags.includes(qid) ? 'on' : ''}`} style={a.flags.includes(qid) ? { borderColor: 'var(--amber)', color: 'var(--amber)' } : undefined} onClick={() => toggle('flags', qid)} title="Flag as difficult">⚑ {a.flags.includes(qid) ? 'Flagged' : 'Flag'}</button>
          </span>
        </div>
        {q.format !== 'fib' && <div className="stem" style={{ fontSize: 16, whiteSpace: 'pre-wrap' }}>{q.stem}</div>}
        {q.format === 'mcq' && order.map((oid, k) => {
          const o = q.options!.find((x) => x.id === oid)!;
          const sel = resp === oid;
          const cls = revealed ? (o.correct ? 'correct' : sel ? 'incorrect' : '') : sel ? 'sel' : '';
          return (
            <button key={oid} className={`choice ${cls}`} onClick={() => setResp(qid, oid)} disabled={revealed} aria-pressed={sel}>
              <span className="l">{LETTERS[k]}</span>
              <span>{o.text}</span>
            </button>
          );
        })}
        {q.format === 'fib' && <FibInput stem={q.stem} value={(resp as string[]) || []} onChange={(v) => setResp(qid, v)} disabled={revealed} />}
        {q.format === 'identification' && <input style={{ marginTop: 10, fontSize: 15 }} value={(resp as string) || ''} onChange={(e) => setResp(qid, e.target.value)} disabled={revealed} placeholder="Your answer" aria-label="Your answer" />}
        {q.format === 'essay' && (
          <>
            <textarea style={{ marginTop: 10, minHeight: 200, fontSize: 14.5 }} value={(resp as string) || ''} onChange={(e) => setResp(qid, e.target.value)} disabled={revealed} placeholder="Compose your response" aria-label="Essay response" />
            <div className="tiny dimmer">{((resp as string) || '').trim().split(/\s+/).filter(Boolean).length} words</div>
          </>
        )}
        {practice && !revealed && (
          <button className="sm" style={{ marginTop: 12 }} disabled={!answered(resp)} onClick={() => persist({ ...a, revealed: [...a.revealed, qid] })}>Check answer</button>
        )}
        {revealed && sc && (
          <div className={`notice ${sc.correct === null ? 'violet' : sc.correct ? 'green' : 'red'}`} style={{ marginTop: 12 }}>
            <div style={{ fontFamily: 'var(--font-display)', letterSpacing: '0.1em', fontSize: 16 }}>
              {sc.correct === null ? `Suggested score ${sc.score}/${sc.max} — check it against the rubric after you submit` : sc.correct ? '✓ Correct' : sc.score > 0 ? `Partly correct (${sc.score}/${sc.max})` : '✗ Not quite'}
            </div>
            {q.format === 'mcq' && <div>Answer: <b>{LETTERS[order.indexOf(q.options!.find((o) => o.correct)!.id)]}. {q.answer}</b></div>}
            {q.format === 'fib' && <div>Answer: <b>{q.blanks!.map((b, k) => `(${k + 1}) ${b.answer}`).join('; ')}</b></div>}
            {q.format === 'identification' && <div>Answer: <b>{q.answer}</b>{sc.matchedBy && sc.correct && sc.matchedBy !== 'exact' ? <span className="dim"> (accepted: {sc.matchedBy})</span> : null}</div>}
            {q.format === 'essay' && <div className="small">Model response: {q.modelAnswer}</div>}
            <div className="small pre" style={{ marginTop: 6 }}>{q.explanation}</div>
            {q.format === 'mcq' && resp && !q.options!.find((o) => o.id === resp)?.correct && <div className="small" style={{ marginTop: 6 }}>Why your choice is wrong: {q.options!.find((o) => o.id === resp)?.rationale}</div>}
            <div style={{ marginTop: 8 }}>{q.sources.slice(0, 2).map((s, k) => <SourcePassage key={k} src={s} />)}</div>
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="stack">
      {strict ? (
        <div className="top1-banner row between">
          <div>
            <div className="tiny dim">Top 1 mode · timed · no hints</div>
            <div className="big">{exam.title}</div>
            <div className="small dim">{a.examinee}</div>
          </div>
          {remaining !== null && <div className={`timer ${remaining < 60 ? 'low' : ''}`}>{fmtDuration(remaining)}</div>}
        </div>
      ) : (
        <div className="topbar">
          <div>
            <h1>{exam.title}</h1>
            <div className="dim small">{a.mode === 'practice' ? 'Practice — check each answer as you go' : 'Test — answers shown after you submit'} · {a.examinee}</div>
          </div>
          <div className="actions" style={{ alignItems: 'center' }}>
            <Seg value={mode} onChange={setMode} options={[{ value: 'single', label: 'One at a time' }, { value: 'all', label: 'All at once' }]} />
          </div>
        </div>
      )}
      <div className="runner">
        <div className="stack">
          {mode === 'single' ? (
            <Panel className="qbox">
              {renderQ(a.order[cur], cur)}
              <div className="row between" style={{ marginTop: 18 }}>
                <button onClick={() => goto(cur - 1)} disabled={cur === 0}>← Previous</button>
                <span className="mono small dim">{cur + 1} / {a.order.length}</span>
                {cur < a.order.length - 1 ? <button className="primary" onClick={() => goto(cur + 1)}>Next →</button> : <button className="primary" onClick={() => submit()}>Submit</button>}
              </div>
            </Panel>
          ) : (
            <>
              {a.order.map((id, i) => renderQ(id, i))}
              <div className="row end"><button className="primary" onClick={() => submit()}>Submit</button></div>
            </>
          )}
        </div>
        <div className="stack" style={{ position: 'sticky', top: 16, alignSelf: 'start' }}>
          <Panel>
            {remaining !== null && !strict && <div className={`timer ${remaining < 60 ? 'low' : ''}`}>{fmtDuration(remaining)}</div>}
            {remaining === null && <div className="mono small dim">Elapsed {fmtDuration(elapsed.current)}</div>}
            <div className="small dim" style={{ margin: '6px 0' }}>{answeredCount} of {a.order.length} answered</div>
            <Bar value={answeredCount / a.order.length} />
            <div className="tiny dimmer" style={{ marginTop: 6 }}>Responses are saved automatically.</div>
          </Panel>
          <Panel>
            <div className="palette">
              {a.order.map((id, i) => (
                <button key={id} className={`${answered(a.responses[id]) ? 'ans' : ''} ${a.flags.includes(id) ? 'flag' : ''} ${i === cur && mode === 'single' ? 'cur' : ''}`} onClick={() => (setMode('single'), goto(i))} title={`Item ${i + 1}${a.flags.includes(id) ? ' — flagged' : ''}${a.bookmarks.includes(id) ? ' — bookmarked' : ''}`}>
                  {a.bookmarks.includes(id) ? '★' : ''}{i + 1}
                </button>
              ))}
            </div>
            <div className="tiny dimmer" style={{ marginTop: 8 }}>Keys: A–E choose · Enter {practice ? 'check / next' : 'next'} · ← → move</div>
          </Panel>
          <button className="primary" style={{ justifyContent: 'center' }} onClick={() => submit()}>Submit</button>
          <button className="ghost sm" onClick={() => go('quizzes')}>Finish later (saved)</button>
        </div>
      </div>
    </div>
  );
}

function answered(r: string | string[] | undefined) {
  if (r === undefined) return false;
  if (Array.isArray(r)) return r.some((x) => x && x.trim());
  return !!r.trim();
}

function FibInput({ stem, value, onChange, disabled }: { stem: string; value: string[]; onChange: (v: string[]) => void; disabled: boolean }) {
  const parts = stem.split(/(_{3,}(?: \(\d+\))?)/);
  let k = -1;
  return (
    <div className="stem" style={{ fontSize: 16, lineHeight: 2.1 }}>
      {parts.map((p, i) => {
        if (/^_{3,}/.test(p)) {
          k++;
          const idx = k;
          return (
            <input
              key={i}
              aria-label={`Blank ${idx + 1}`}
              disabled={disabled}
              value={value[idx] || ''}
              placeholder={`(${idx + 1})`}
              onChange={(e) => {
                const v = value.slice();
                v[idx] = e.target.value;
                onChange(v);
              }}
              style={{ display: 'inline-block', width: 190, margin: '0 4px', padding: '3px 6px' }}
            />
          );
        }
        return <span key={i}>{p}</span>;
      })}
    </div>
  );
}
