import { useEffect, useState } from 'react';
import { db } from '../db';
import type { Option, Question, Sentence, SourceRef } from '../types';
import { BLOOM_INFO, FORMAT_LABEL, levelCode, levelName } from '../engine/levels';
import { citeShort } from '../engine/context';
import { LETTERS, uid } from '../lib/util';
import { Highlight, Modal, NumberInput, Field } from './kit';

export function QBadges({ q }: { q: Question }) {
  return (
    <>
      <span className="badge violet">{FORMAT_LABEL[q.format]}</span>
      <span className="badge">{levelName(q.level)}</span>
      {q.edited && <span className="badge">edited</span>}
      {q.tags.filter((t) => t !== 'copy').map((t) => (
        <span key={t} className={`badge ${t === 'source-replaced' ? 'red' : ''}`}>{t === 'source-replaced' ? 'book was replaced — check' : `#${t}`}</span>
      ))}
    </>
  );
}

export function SourcePassage({ src }: { src: SourceRef }) {
  const [ctx, setCtx] = useState<Sentence[] | null>(null);
  useEffect(() => {
    let live = true;
    (async () => {
      const first = await db.sentences.get(src.sentenceIds[0]);
      if (!first) return live && setCtx([]);
      const near = await db.sentences.where('docId').equals(first.docId).filter((s) => Math.abs(s.idx - first.idx) <= 2).toArray();
      if (live) setCtx(near.filter((s) => src.sentenceIds.includes(s.id) || !s.noise).sort((a, b) => a.idx - b.idx));
    })();
    return () => {
      live = false;
    };
  }, [src.sentenceIds.join()]);
  return (
    <div>
      <div className="tiny mono dim">
        {citeShort(src)}
        
      </div>
      <blockquote>
        {ctx === null ? (
          src.passage
        ) : ctx.length ? (
          ctx.map((s) => (
            <span key={s.id} style={src.sentenceIds.includes(s.id) ? { color: 'var(--text)', background: 'rgba(242,162,12,0.18)' } : undefined}>
              {s.text}{' '}
            </span>
          ))
        ) : (
          <span>{src.passage} <span className="red tiny">(source document no longer in archive)</span></span>
        )}
      </blockquote>
    </div>
  );
}

export function OptionList(props: { q: Question; order?: string[]; showKey: boolean; chosen?: string }) {
  const opts = (props.order || props.q.options!.map((o) => o.id)).map((id) => props.q.options!.find((o) => o.id === id)!).filter(Boolean);
  return (
    <ul className="opts">
      {opts.map((o, i) => (
        <li key={o.id} className={props.showKey && o.correct ? 'key' : props.chosen === o.id && !o.correct ? 'wrong' : ''}>
          <span className="l">{LETTERS[i]}.</span>
          <span>
            {o.text}
            {props.chosen === o.id && <span className="badge" style={{ marginLeft: 8 }}>selected</span>}
          </span>
        </li>
      ))}
    </ul>
  );
}

export function QuestionDetails(props: { q: Question; order?: string[]; open?: boolean }) {
  const { q } = props;
  const opts = q.options ? (props.order || q.options.map((o) => o.id)).map((id) => q.options!.find((o) => o.id === id)!).filter(Boolean) : [];
  return (
    <>
      <details open={props.open}>
        <summary>Answer &amp; explanation</summary>
        <div className="stack small">
          {q.format === 'mcq' && (
            <div>
              <b className="green">Answer: {LETTERS[opts.findIndex((o) => o.correct)]}. {q.answer}</b>
            </div>
          )}
          {q.format === 'fib' && (
            <div>
              {q.blanks!.map((b, i) => (
                <div key={i}>
                  <b className="green">({i + 1}) {b.answer}</b>
                  {b.alternatives.length > 0 && <span className="dim"> — also accepted: {b.alternatives.join(', ')}</span>}
                </div>
              ))}
            </div>
          )}
          {q.format === 'identification' && (
            <div>
              <b className="green">Answer: {q.answer}</b>
              {q.alternatives?.length ? <span className="dim"> — also accepted: {q.alternatives.join(', ')}</span> : null}
            </div>
          )}
          <div><span className="dimmer">Topic: </span>{q.conceptTested}</div>
          <div className="pre">{q.explanation}</div>
          {q.format === 'mcq' && (
            <div className="col" style={{ gap: 4 }}>
              {opts.map((o, i) => (
                <div key={o.id} className={o.correct ? 'green' : 'dim'}>
                  <span className="mono">{LETTERS[i]}.</span> {o.rationale}
                </div>
              ))}
            </div>
          )}
          {q.format === 'essay' && (
            <>
              <div><span className="dimmer">Model answer: </span>{q.modelAnswer}</div>
              <div className="chips">{(q.essentialConcepts || []).map((c) => <span className="chip" key={c}>{c}</span>)}</div>
              <table className="t">
                <thead><tr><th>Criterion</th><th>Description</th><th className="num">Points</th></tr></thead>
                <tbody>{(q.rubric || []).map((r) => <tr key={r.id}><td>{r.name}</td><td>{r.description}</td><td className="num">{r.points}</td></tr>)}</tbody>
              </table>
            </>
          )}
          {q.background && <div className="dim"><span className="dimmer">More from the book: </span>{q.background}</div>}
        </div>
      </details>
      <details>
        <summary>Where this is in the book</summary>
        <div className="stack">{q.sources.map((s, i) => <SourcePassage key={i} src={s} />)}</div>
      </details>
      <details>
        <summary>Why this difficulty · quality check</summary>
        <div className="stack small">
          <ul style={{ margin: 0, paddingLeft: 18 }}>{q.difficultyPreview.map((p, i) => <li key={i}>{p}</li>)}</ul>
          <div className="tiny dimmer">Type: {q.approachLabel} · thinking skill: {BLOOM_INFO[q.bloom].label} · {q.basis === 'direct' ? 'stated directly in the book' : 'applies what the book says'}</div>
          <table className="t">
            <tbody>
              {q.quality.map((c, i) => (
                <tr key={i}>
                  <td style={{ width: 24 }}><span className={`dot ${c.status === 'pass' ? 'green' : c.status === 'warn' ? 'amber' : 'red'}`} /></td>
                  <td style={{ width: 170 }}>{c.name}</td>
                  <td className="dim">{c.note}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </>
  );
}

export function QuestionCard(props: { q: Question; num?: number; order?: string[]; showKey?: boolean; actions?: React.ReactNode; highlight?: string[] }) {
  const { q } = props;
  const failing = q.quality.some((c) => c.status === 'fail');
  return (
    <div className={`qcard ${failing ? 'fail' : ''}`}>
      <div className="qhead">
        {props.num !== undefined && <span className="violet" style={{ fontWeight: 600, marginRight: 4 }}>{props.num}.</span>}
        <QBadges q={q} />
        <span style={{ marginLeft: 'auto' }} className="row">{props.actions}</span>
      </div>
      <div className="stem">{props.highlight ? <Highlight text={q.stem} terms={props.highlight} /> : q.stem}</div>
      {q.format === 'mcq' && <OptionList q={q} order={props.order} showKey={!!props.showKey} />}
      <QuestionDetails q={q} order={props.order} />
    </div>
  );
}

// ─────────────────────────── editor ───────────────────────────
export function QuestionEditor(props: { q: Question; onSave: (q: Question) => void; onClose: () => void }) {
  const [q, setQ] = useState<Question>(() => JSON.parse(JSON.stringify(props.q)));
  const set = (patch: Partial<Question>) => setQ({ ...q, ...patch });
  const setOpt = (i: number, patch: Partial<Option>) => set({ options: q.options!.map((o, k) => (k === i ? { ...o, ...patch } : o)) });
  const keyCount = q.options?.filter((o) => o.correct).length ?? 1;
  const valid = q.stem.trim() && (q.format !== 'mcq' || (keyCount === 1 && q.options!.every((o) => o.text.trim())));
  return (
    <Modal
      title={`Edit question — ${FORMAT_LABEL[q.format]}`}
      onClose={props.onClose}
      footer={
        <>
          {!valid && <span className="red small">{q.format === 'mcq' && keyCount !== 1 ? 'Exactly one option must be keyed correct.' : 'Stem and options are required.'}</span>}
          <button onClick={props.onClose}>Cancel</button>
          <button
            className="primary"
            disabled={!valid}
            onClick={() => {
              const answer = q.format === 'mcq' ? q.options!.find((o) => o.correct)!.text : q.format === 'fib' ? q.blanks!.map((b) => b.answer).join(' | ') : q.answer;
              const points = q.format === 'essay' ? (q.rubric || []).reduce((a, r) => a + r.points, 0) || q.points : q.format === 'fib' ? q.blanks!.length : q.points;
              props.onSave({ ...q, answer, points, edited: true, updatedAt: Date.now() });
            }}
          >
            Save changes
          </button>
        </>
      }
    >
      <div className="stack">
        <Field label="Stem / question">
          <textarea rows={4} value={q.stem} onChange={(e) => set({ stem: e.target.value })} />
        </Field>
        {q.format === 'mcq' && (
          <div className="stack">
            {q.options!.map((o, i) => (
              <div key={o.id} className="grid" style={{ gridTemplateColumns: '34px 1fr', gap: 8 }}>
                <label className="check" title="Keyed answer">
                  <input type="radio" name="key" checked={o.correct} onChange={() => set({ options: q.options!.map((x, k) => ({ ...x, correct: k === i })) })} />
                  <span className="mono">{LETTERS[i]}</span>
                </label>
                <div className="col" style={{ gap: 4 }}>
                  <input value={o.text} onChange={(e) => setOpt(i, { text: e.target.value })} />
                  <input className="small" value={o.rationale} placeholder="Rationale for this option" onChange={(e) => setOpt(i, { rationale: e.target.value })} />
                </div>
              </div>
            ))}
            <div className="row">
              {q.options!.length < 5 && <button className="sm" onClick={() => set({ options: [...q.options!, { id: uid('o'), text: '', correct: false, rationale: '' }] })}>+ Option</button>}
              {q.options!.length > 2 && <button className="sm" onClick={() => set({ options: q.options!.slice(0, -1).some((o) => o.correct) ? q.options!.slice(0, -1) : q.options! })}>− Last option</button>}
            </div>
          </div>
        )}
        {q.format === 'fib' &&
          q.blanks!.map((b, i) => (
            <div key={i} className="grid g2">
              <Field label={`Blank ${i + 1} answer`}><input value={b.answer} onChange={(e) => set({ blanks: q.blanks!.map((x, k) => (k === i ? { ...x, answer: e.target.value } : x)) })} /></Field>
              <Field label="Accepted alternatives (comma-separated)"><input value={b.alternatives.join(', ')} onChange={(e) => set({ blanks: q.blanks!.map((x, k) => (k === i ? { ...x, alternatives: e.target.value.split(',').map((s) => s.trim()).filter(Boolean) } : x)) })} /></Field>
            </div>
          ))}
        {q.format === 'identification' && (
          <div className="grid g2">
            <Field label="Expected answer"><input value={q.answer} onChange={(e) => set({ answer: e.target.value })} /></Field>
            <Field label="Accepted alternatives (comma-separated)"><input value={(q.alternatives || []).join(', ')} onChange={(e) => set({ alternatives: e.target.value.split(',').map((s) => s.trim()).filter(Boolean) })} /></Field>
          </div>
        )}
        {q.format === 'essay' && (
          <>
            <Field label="Model response"><textarea rows={4} value={q.modelAnswer || ''} onChange={(e) => set({ modelAnswer: e.target.value })} /></Field>
            <Field label="Essential concepts (comma-separated)"><input value={(q.essentialConcepts || []).join(', ')} onChange={(e) => set({ essentialConcepts: e.target.value.split(',').map((s) => s.trim()).filter(Boolean) })} /></Field>
            <div>
              <div className="row between"><h4>Scoring rubric</h4><span className="mono small">Total: {(q.rubric || []).reduce((a, r) => a + r.points, 0)} pts</span></div>
              {(q.rubric || []).map((r, i) => (
                <div key={r.id} className="grid" style={{ gridTemplateColumns: '1fr 2fr 80px 30px', gap: 6, marginTop: 6 }}>
                  <input value={r.name} onChange={(e) => set({ rubric: q.rubric!.map((x, k) => (k === i ? { ...x, name: e.target.value } : x)) })} />
                  <input value={r.description} onChange={(e) => set({ rubric: q.rubric!.map((x, k) => (k === i ? { ...x, description: e.target.value } : x)) })} />
                  <NumberInput value={r.points} min={0} max={100} onChange={(n) => set({ rubric: q.rubric!.map((x, k) => (k === i ? { ...x, points: n } : x)) })} />
                  <button className="ghost" aria-label="Remove criterion" onClick={() => set({ rubric: q.rubric!.filter((_, k) => k !== i) })}>✕</button>
                </div>
              ))}
              <button className="sm" style={{ marginTop: 6 }} onClick={() => set({ rubric: [...(q.rubric || []), { id: uid('r'), name: 'Criterion', description: '', points: 1 }] })}>+ Criterion</button>
            </div>
          </>
        )}
        <Field label="Explanation / rationale"><textarea rows={3} value={q.explanation} onChange={(e) => set({ explanation: e.target.value })} /></Field>
        <div className="grid g3">
          <Field label="Concept tested"><input value={q.conceptTested} onChange={(e) => set({ conceptTested: e.target.value })} /></Field>
          <Field label="Tags (comma-separated)"><input value={q.tags.join(', ')} onChange={(e) => set({ tags: e.target.value.split(',').map((s) => s.trim()).filter(Boolean) })} /></Field>
          {q.format !== 'essay' && q.format !== 'fib' && <Field label="Points"><NumberInput value={q.points} min={1} max={20} onChange={(n) => set({ points: n })} /></Field>}
        </div>
      </div>
    </Modal>
  );
}
