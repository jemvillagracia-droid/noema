import { useEffect, useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db, deleteDocument, getSettings } from '../db';
import type { Bloom, DocRecord, ExamConfig, Level, Scope } from '../types';
import { BLOOMS } from '../types';
import { ACCEPT, createDocRecord, enqueue } from '../ingest/pipeline';
import { defaultConfig, generateExam, saveExam } from '../engine/generate';
import { AUTO_BLOOM, BLOOM_INFO, LEVELS } from '../engine/levels';
import { Bar, Loader, NumberInput, useUI } from '../ui/kit';
import { ScopeTree } from '../ui/ScopeTree';
import { go } from '../ui/router';
import { apportion, fmtBytes } from '../lib/util';
import { loadSampleDocument } from '../sample/load';

type TypeKey = keyof ExamConfig['formats'];
const TYPES: { key: TypeKey; label: string; hint: string }[] = [
  { key: 'mcq', label: 'Multiple choice', hint: 'A–D choices' },
  { key: 'identification', label: 'Identification', hint: 'Type the term' },
  { key: 'fib', label: 'Fill in the blank', hint: 'Complete the sentence' },
  { key: 'essay', label: 'Essay', hint: 'With rubric' },
];
const COUNTS = [10, 20, 30, 50];
const PREFS = 'noema-create-prefs';

interface Prefs {
  count: number;
  types: TypeKey[];
  level: Level;
  mcqOptions: 4 | 5;
  timeLimitMin: number;
  blooms: Bloom[]; // empty = automatic (matched to difficulty)
}
function loadPrefs(): Prefs {
  try {
    const p = JSON.parse(localStorage.getItem(PREFS) || '{}');
    return { count: 20, types: ['mcq'], level: 2, mcqOptions: 4, timeLimitMin: 0, blooms: [], ...p };
  } catch {
    return { count: 20, types: ['mcq'], level: 2, mcqOptions: 4, timeLimitMin: 0, blooms: [] };
  }
}

/** Split the total across the chosen types: multiple choice gets the most; essays stay few. */
export function splitCount(total: number, types: TypeKey[]): ExamConfig['formats'] {
  const f = { mcq: 0, identification: 0, fib: 0, essay: 0 };
  if (!types.length || total <= 0) return f;
  if (types.length === 1) return { ...f, [types[0]]: total };
  let rest = total;
  if (types.includes('essay')) {
    f.essay = Math.max(1, Math.min(3, Math.round(total * 0.1)));
    rest -= f.essay;
  }
  const others = types.filter((t) => t !== 'essay');
  const w: Record<TypeKey, number> = { mcq: 6, identification: 2, fib: 2, essay: 0 };
  apportion(rest, others.map((t) => w[t])).forEach((n, i) => (f[others[i]] = n));
  return f;
}

const STATUS: Record<DocRecord['status'], string> = { queued: 'Waiting…', processing: 'Reading…', ready: 'Ready', error: 'Could not read' };

export default function Create() {
  const { toast, confirm } = useUI();
  const docs = useLiveQuery(() => db.documents.orderBy('uploadedAt').reverse().toArray(), [], [] as DocRecord[]);
  const [prefs, setPrefs] = useState<Prefs>(loadPrefs);
  const [scopes, setScopes] = useState<Scope[]>([]);
  const [chaptersFor, setChaptersFor] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [topic, setTopic] = useState('');
  const [over, setOver] = useState(false);
  const [busy, setBusy] = useState<{ msg: string; f: number } | null>(null);
  const [error, setError] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const autoSelected = useRef(new Set<string>());

  useEffect(() => {
    try {
      localStorage.setItem(PREFS, JSON.stringify(prefs));
    } catch {
      /* ignore */
    }
  }, [prefs]);
  useEffect(() => {
    if (!localStorage.getItem(PREFS)) getSettings().then((s) => setPrefs((p) => ({ ...p, mcqOptions: s.defaultMcqOptions })));
  }, []);
  // auto-select a file the moment it finishes reading; drop selections of deleted files
  useEffect(() => {
    const readyIds = new Set(docs.filter((d) => d.status === 'ready').map((d) => d.id));
    const fresh = docs.filter((d) => d.status === 'ready' && !autoSelected.current.has(d.id));
    fresh.forEach((d) => autoSelected.current.add(d.id));
    const add = fresh.filter((d) => Date.now() - d.uploadedAt < 10 * 60_000 || readyIds.size === 1).map((d) => d.id);
    setScopes((cur) => {
      const kept = cur.filter((s) => readyIds.has(s.docId));
      const extra = add.filter((id) => !kept.some((s) => s.docId === id)).map((docId) => ({ docId, nodeIds: [] as string[] }));
      return kept.length === cur.length && !extra.length ? cur : [...kept, ...extra];
    });
  }, [docs]);

  const ready = docs.filter((d) => d.status === 'ready');
  const reading = docs.filter((d) => d.status === 'queued' || d.status === 'processing');
  const formats = splitCount(prefs.count, prefs.types);
  const docMap = useMemo(() => new Map(docs.map((d) => [d.id, d])), [docs]);

  const add = async (files: FileList | File[]) => {
    const list = Array.from(files);
    if (!list.length) return;
    for (const f of list) enqueue((await createDocRecord(f, 'General')).id);
    toast('', `Reading ${list.length} file(s)…`);
  };
  const toggleDoc = (id: string) => setScopes((s) => (s.some((x) => x.docId === id) ? s.filter((x) => x.docId !== id) : [...s, { docId: id, nodeIds: [] }]));
  const toggleType = (t: TypeKey) => setPrefs((p) => ({ ...p, types: p.types.includes(t) ? (p.types.length > 1 ? p.types.filter((x) => x !== t) : p.types) : [...p.types, t] }));

  const make = async () => {
    setError('');
    const first = docMap.get(scopes[0].docId);
    const cfg: ExamConfig = {
      ...defaultConfig(),
      title: title.trim() || `${first?.title || 'Quiz'}${scopes.length > 1 ? ` + ${scopes.length - 1} more` : ''}`,
      scopes, topic, formats, level: prefs.level, mcqOptions: prefs.mcqOptions, timeLimitMin: prefs.timeLimitMin,
      showAnswerKey: 'after', presentation: 'single',
      ...(prefs.blooms.length
        ? { bloomMode: 'custom' as const, bloomCustomUnit: 'percent' as const, bloomCustom: Object.fromEntries(prefs.blooms.map((b, i) => [b, apportion(100, prefs.blooms.map(() => 1))[i]])) }
        : { bloomMode: 'auto' as const }),
    };
    setBusy({ msg: 'Reading your material…', f: 0.02 });
    try {
      const res = await generateExam(cfg, (m, f) => setBusy({ msg: m.includes(' — ') ? m.split(' — ').pop()!.replace(/^./, (c) => c.toUpperCase()) : 'Writing questions…', f }));
      const qs = [...res.reused, ...res.questions];
      if (!qs.length) {
        setError(topic ? `Nothing about “${topic}” was found in the selected pages. Try a different topic or select more chapters.` : 'This material has too few clearly stated terms and definitions to make questions from. Try more chapters, or a text-based (not photographed) file.');
        return;
      }
      const missing = res.shortfall.reduce((a, s) => a + s.missing, 0);
      const exam = await saveExam({ ...cfg, formats: { mcq: 0, identification: 0, fib: 0, essay: 0, ...Object.fromEntries((['mcq', 'identification', 'fib', 'essay'] as TypeKey[]).map((k) => [k, qs.filter((q) => q.format === k).length])) } }, qs, missing ? [`${missing}`] : []);
      go(`quiz/${exam.id}${missing ? `?short=${missing}` : ''}`);
    } catch (e) {
      console.error(e);
      setError(`Something went wrong while making the quiz: ${(e as Error).message}`);
    } finally {
      setBusy(null);
    }
  };

  const canMake = scopes.length > 0 && prefs.count > 0 && !busy;

  return (
    <div className="create">
      <section className="create-files">
        <div className="step-title"><span className="step-n">1</span> Your material</div>
        <div
          className={`drop ${over ? 'over' : ''} ${docs.length ? 'compact' : ''}`}
          onClick={() => input.current?.click()}
          onDragOver={(e) => (e.preventDefault(), setOver(true))}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => (e.preventDefault(), setOver(false), add(e.dataTransfer.files))}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && input.current?.click()}
        >
          <div className="drop-ico" aria-hidden="true">⬆</div>
          <div className="big">{docs.length ? 'Add more files' : 'Drop a PDF or handout here'}</div>
          <div className="dim small">or click to choose · PDF, Word, PowerPoint, text, photos of pages</div>
          <input ref={input} type="file" multiple accept={ACCEPT} style={{ display: 'none' }} onChange={(e) => (add(e.target.files || []), (e.target.value = ''))} />
        </div>
        {!docs.length && (
          <button className="link" onClick={async () => (await loadSampleDocument(), toast('', 'Sample handout added.', 'ok'))}>No file handy? Try a sample handout</button>
        )}
        <div className="files">
          {docs.map((d) => {
            const sel = scopes.find((s) => s.docId === d.id);
            const ok = d.status === 'ready';
            return (
              <div key={d.id} className={`file ${sel ? 'sel' : ''} ${ok ? '' : 'off'}`}>
                <label className="file-main">
                  <input type="checkbox" disabled={!ok} checked={!!sel} onChange={() => toggleDoc(d.id)} aria-label={`Use ${d.title}`} />
                  <span className="file-ico" aria-hidden="true">{d.format === 'pdf' ? 'PDF' : d.format === 'docx' || d.format === 'doc' ? 'DOC' : d.format === 'pptx' || d.format === 'ppt' ? 'PPT' : d.format === 'image' ? 'IMG' : 'TXT'}</span>
                  <span className="file-text">
                    <span className="file-name">{d.title}</span>
                    <span className="tiny dim">
                      {ok ? `${d.toc.length} chapter${d.toc.length === 1 ? '' : 's'} · ${d.stats.concepts} key terms${d.pageCount ? ` · ${d.pageCount} pages` : ''}` : d.status === 'error' ? d.statusMessage : `${STATUS[d.status]} ${d.statusMessage && d.status === 'processing' ? `· ${d.statusMessage}` : ''}`}
                      {' · '}{fmtBytes(d.size)}
                    </span>
                    {!ok && d.status !== 'error' && <Bar value={d.progress} striped />}
                  </span>
                </label>
                <span className="file-actions">
                  {ok && sel && (
                    <button className="xs ghost" onClick={() => setChaptersFor(chaptersFor === d.id ? null : d.id)}>
                      {sel.nodeIds.length ? `${sel.nodeIds.length} chapter(s)` : 'All chapters'} ▾
                    </button>
                  )}
                  <button className="xs ghost" aria-label={`Remove ${d.title}`} title="Remove file" onClick={async () => (await confirm('Remove file', `Remove “${d.title}”? Quizzes already made from it are kept.`, 'Remove', true)) && deleteDocument(d.id, false)}>✕</button>
                </span>
                {chaptersFor === d.id && sel && (
                  <div className="file-chapters">
                    <ScopeTree docs={[d]} value={scopes.filter((s) => s.docId === d.id)} onChange={(v) => setScopes([...scopes.filter((s) => s.docId !== d.id), ...(v.length ? v : [{ docId: d.id, nodeIds: [] }])])} />
                  </div>
                )}
              </div>
            );
          })}
        </div>
        {d1Warn(docs)}
      </section>

      <section className="create-settings">
        <div className="step-title"><span className="step-n">2</span> Your quiz</div>
        <div className="setting">
          <div className="setting-label">How many questions?</div>
          <div className="pills">
            {COUNTS.map((n) => (
              <button key={n} className={prefs.count === n ? 'on' : ''} onClick={() => setPrefs({ ...prefs, count: n })}>{n}</button>
            ))}
            <span className="pill-input">
              <NumberInput value={prefs.count} min={1} max={200} onChange={(n) => setPrefs({ ...prefs, count: n })} />
            </span>
          </div>
        </div>
        <div className="setting">
          <div className="setting-label">Question types</div>
          <div className="types">
            {TYPES.map((t) => (
              <button key={t.key} className={`type ${prefs.types.includes(t.key) ? 'on' : ''}`} onClick={() => toggleType(t.key)} aria-pressed={prefs.types.includes(t.key)}>
                <span className="type-check" aria-hidden="true">{prefs.types.includes(t.key) ? '✓' : ''}</span>
                <span>
                  <span className="type-label">{t.label}</span>
                  <span className="tiny dim">{prefs.types.includes(t.key) && prefs.types.length > 1 ? `${formats[t.key]} question${formats[t.key] === 1 ? '' : 's'}` : t.hint}</span>
                </span>
              </button>
            ))}
          </div>
        </div>
        <div className="setting">
          <div className="setting-label">Difficulty <span className="dim small">— {LEVELS[prefs.level - 1].summary}</span></div>
          <div className="levels">
            {LEVELS.map((l) => (
              <button key={l.level} className={prefs.level === l.level ? 'on' : ''} onClick={() => setPrefs({ ...prefs, level: l.level })}>{l.name}</button>
            ))}
          </div>
        </div>
        <div className="setting">
          <div className="setting-label">
            Thinking skills <span className="dim small">(Bloom’s taxonomy) — {prefs.blooms.length ? prefs.blooms.map((b) => BLOOM_INFO[b].label).join(', ') : `Auto: ${Object.entries(AUTO_BLOOM[prefs.level]).map(([b, v]) => `${BLOOM_INFO[b as Bloom].label} ${v}%`).join(' · ')}`}</span>
          </div>
          <div className="levels">
            <button className={!prefs.blooms.length ? 'on' : ''} onClick={() => setPrefs({ ...prefs, blooms: [] })}>Auto</button>
            {BLOOMS.map((b) => (
              <button key={b} title={BLOOM_INFO[b].desc} className={prefs.blooms.includes(b) ? 'on' : ''} onClick={() => setPrefs({ ...prefs, blooms: prefs.blooms.includes(b) ? prefs.blooms.filter((x) => x !== b) : [...prefs.blooms, b] })}>
                {BLOOM_INFO[b].label}
              </button>
            ))}
          </div>
          {prefs.blooms.includes('create') && !prefs.types.includes('essay') && <div className="tiny amber" style={{ marginTop: 6 }}>“Create” needs written answers — tick Essay to include it.</div>}
        </div>
        <details className="more">
          <summary>More options</summary>
          <div className="grid g2" style={{ marginTop: 10 }}>
            <label className="field"><span>Quiz title</span><input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Named after the file" /></label>
            <label className="field"><span>Only about (topic)</span><input value={topic} onChange={(e) => setTopic(e.target.value)} placeholder="e.g. photosynthesis" /></label>
            <label className="field"><span>Choices per question</span>
              <select value={prefs.mcqOptions} onChange={(e) => setPrefs({ ...prefs, mcqOptions: Number(e.target.value) as 4 | 5 })}><option value={4}>4 (A–D)</option><option value={5}>5 (A–E)</option></select>
            </label>
            <label className="field"><span>Time limit (minutes, 0 = none)</span><NumberInput value={prefs.timeLimitMin} min={0} max={300} onChange={(n) => setPrefs({ ...prefs, timeLimitMin: n })} /></label>
          </div>
        </details>
        {error && <div className="notice red" style={{ marginTop: 12 }}>{error}</div>}
        {busy ? (
          <div className="making">
            <div className="status-line"><Loader /> {busy.msg}</div>
            <Bar value={busy.f} />
          </div>
        ) : (
          <button className="primary make" disabled={!canMake} onClick={make}>
            Make quiz
            <span className="make-sub">{prefs.count} questions · {LEVELS[prefs.level - 1].name}</span>
          </button>
        )}
        {!scopes.length && <div className="tiny dim center" style={{ marginTop: 8 }}>{reading.length ? 'Your file is being read — this takes a few seconds.' : ready.length ? 'Tick a file on the left to use it.' : 'Add a file to begin.'}</div>}
      </section>
    </div>
  );
}

function d1Warn(docs: DocRecord[]) {
  const w = docs.filter((d) => d.status === 'ready' && d.stats.concepts < 5);
  if (!w.length) return null;
  return <div className="notice small">“{w[0].title}” has very few defined terms, so only a few questions can be made from it. Scanned photos and slides with only headings give the fewest questions.</div>;
}
