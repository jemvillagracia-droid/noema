import { useEffect, useRef, useState } from 'react';
import { db, defaultSettings, exportBackup, getSettings, importBackup, logActivity, saveSettings } from '../db';
import type { ExportTemplate, Settings } from '../types';
import { Field, Loader, NumberInput, Panel, Seg, TopBar, useUI } from '../ui/kit';
import { downloadBlob, fmtBytes, uid } from '../lib/util';

const FONTS = ['Times New Roman', 'Arial', 'Calibri', 'Cambria', 'Georgia', 'Garamond', 'Book Antiqua', 'Courier New'];
const OCR_LANGS: [string, string][] = [['eng', 'English'], ['fil', 'Filipino'], ['spa', 'Spanish'], ['fra', 'French'], ['deu', 'German'], ['por', 'Portuguese'], ['ita', 'Italian'], ['eng+fil', 'English + Filipino']];

export default function SettingsPage() {
  const { toast, confirm } = useUI();
  const [s, setS] = useState<Settings | null>(null);
  const [usage, setUsage] = useState<string>('');
  const fileRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    getSettings().then(setS);
    navigator.storage?.estimate?.().then((e) => setUsage(`${fmtBytes(e.usage || 0)} used of ${fmtBytes(e.quota || 0)} available`)).catch(() => undefined);
  }, []);
  if (!s) return <div className="status-line"><Loader /> Loading settings</div>;
  const set = (p: Partial<Settings>) => setS({ ...s, ...p });
  const tpl = s.templates.find((t) => t.id === s.activeTemplateId) || s.templates[0];
  const setTpl = (p: Partial<ExportTemplate>) => set({ templates: s.templates.map((t) => (t.id === tpl.id ? { ...t, ...p } : t)) });
  const save = async () => {
    await saveSettings(s);
    await logActivity('SYSTEM SETTINGS', 'Configuration updated', 'ok');
    toast('', 'Settings saved.', 'ok');
  };
  return (
    <div className="stack">
      <TopBar code="" title="Settings" actions={<button className="primary" onClick={save}>Save settings</button>} />
      <div className="grid">
        <Panel title="Quiz options">
          <div className="stack">
            <Field label="Default choices per question"><Seg value={s.defaultMcqOptions} onChange={(v) => set({ defaultMcqOptions: v })} options={[{ value: 4, label: '4 (A–D)' }, { value: 5, label: '5 (A–E)' }]} /></Field>
            <Field label="Wrong-choice safety (advanced)" hint="How similar a wrong choice may be to the right answer. Lower = safer, higher = harder. Default 0.80.">
              <NumberInput value={s.distinctnessCap} min={0.3} max={0.95} step={0.05} onChange={(n) => set({ distinctnessCap: n })} />
            </Field>
            <Field label="Spelling tolerance" hint="How close a typed answer must be to count as correct (1 = exact spelling).">
              <NumberInput value={s.fuzzyThreshold} min={0.6} max={1} step={0.01} onChange={(n) => set({ fuzzyThreshold: n })} />
            </Field>
            <Field label="Seconds per question in Top 1 tests"><NumberInput value={s.top1SecondsPerItem} min={15} max={300} onChange={(n) => set({ top1SecondsPerItem: n })} /></Field>
          </div>
          <h4 style={{ marginTop: 16 }}>Scanned books</h4>
          <div className="grid g2" style={{ marginTop: 6 }}>
            <label className="check"><input type="checkbox" checked={s.ocrEnabled} onChange={(e) => set({ ocrEnabled: e.target.checked })} /> Read scanned pages and photos</label>
            <Field label="Language"><select value={s.ocrLanguage} onChange={(e) => set({ ocrLanguage: e.target.value })}>{OCR_LANGS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Field>
          </div>
          <div className="tiny dimmer" style={{ marginTop: 6 }}>Needs internet the first time only.</div>
        </Panel>
      </div>

      <Panel
        title="Print layout"
        actions={
          <>
            <select value={s.activeTemplateId} onChange={(e) => set({ activeTemplateId: e.target.value })} style={{ width: 240 }}>
              {s.templates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
            <button className="sm" onClick={() => { const t = { ...tpl, id: uid('tpl'), name: `${tpl.name} (copy)` }; set({ templates: [...s.templates, t], activeTemplateId: t.id }); }}>Duplicate</button>
            <button className="sm danger" disabled={s.templates.length < 2} onClick={() => { const rest = s.templates.filter((t) => t.id !== tpl.id); set({ templates: rest, activeTemplateId: rest[0].id }); }}>Delete</button>
          </>
        }
      >
        <div className="grid g3">
          <Field label="Template name"><input value={tpl.name} onChange={(e) => setTpl({ name: e.target.value })} /></Field>
          <Field label="Institution / school name"><input value={tpl.institution} onChange={(e) => setTpl({ institution: e.target.value })} /></Field>
          <Field label="Subject"><input value={tpl.subject} onChange={(e) => setTpl({ subject: e.target.value })} /></Field>
          <Field label="Header text"><input value={tpl.headerText} onChange={(e) => setTpl({ headerText: e.target.value })} placeholder="e.g. College of Arts and Sciences" /></Field>
          <Field label="Footer text"><input value={tpl.footerText} onChange={(e) => setTpl({ footerText: e.target.value })} /></Field>
          <Field label="Font"><select value={tpl.font} onChange={(e) => setTpl({ font: e.target.value })}>{FONTS.map((f) => <option key={f}>{f}</option>)}</select></Field>
          <Field label="Font size (pt)"><NumberInput value={tpl.fontSize} min={8} max={16} onChange={(n) => setTpl({ fontSize: n })} /></Field>
          <Field label="Margins (inches)"><NumberInput value={tpl.marginIn} min={0.4} max={2} step={0.1} onChange={(n) => setTpl({ marginIn: n })} /></Field>
        </div>
        <Field label="General instructions" style={{ marginTop: 10 }}><textarea rows={3} value={tpl.instructions} onChange={(e) => setTpl({ instructions: e.target.value })} /></Field>
        <div className="row" style={{ marginTop: 10 }}>
          <label className="check"><input type="checkbox" checked={tpl.includeNameLine} onChange={(e) => setTpl({ includeNameLine: e.target.checked })} /> Name line</label>
          <label className="check"><input type="checkbox" checked={tpl.includeDateLine} onChange={(e) => setTpl({ includeDateLine: e.target.checked })} /> Date line</label>
          <label className="check"><input type="checkbox" checked={tpl.includeScoreLine} onChange={(e) => setTpl({ includeScoreLine: e.target.checked })} /> Score line</label>
          <label className="check"><input type="checkbox" checked={tpl.includeAnswerSheet} onChange={(e) => setTpl({ includeAnswerSheet: e.target.checked })} /> Answer sheet</label>
          <label className="check"><input type="checkbox" checked={tpl.pageNumbers} onChange={(e) => setTpl({ pageNumbers: e.target.checked })} /> Page numbering</label>
        </div>
        <div className="tiny dimmer" style={{ marginTop: 6 }}>Word exports are fully editable documents. PDF exports map fonts to the closest standard PDF family (Times, Helvetica or Courier).</div>
      </Panel>

        
      <Panel title="Your data">
        <div className="small dim">Everything is saved in this browser on this device. Download a backup to move it to another computer. {usage}</div>
        <div className="row" style={{ marginTop: 10 }}>
          <button onClick={async () => downloadBlob(await exportBackup(), `noema-backup-${new Date().toISOString().slice(0, 10)}.json`)}>Download backup</button>
          <button onClick={() => fileRef.current?.click()}>Restore backup</button>
          <input ref={fileRef} type="file" accept=".json,application/json" style={{ display: 'none' }} onChange={async (e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (!f) return;
            try {
              await importBackup(f);
              toast('ARCHIVE RESTORED', 'Backup merged into the local archive.', 'ok');
              setS(await getSettings());
            } catch (err) {
              toast('RESTORE FAILURE', (err as Error).message, 'error');
            }
          }} />
          <button onClick={async () => { if (await confirm('Restore defaults', 'Reset all settings and templates to their defaults? Your data is not affected.', 'Reset settings')) { const d = defaultSettings(); await saveSettings(d); setS(d); } }}>Reset settings</button>
          <button className="danger" onClick={async () => {
            if (!(await confirm('Erase all data', 'Permanently erase every document, question, examination, result and setting stored by NOEMA in this browser?', 'Erase everything', true))) return;
            await db.delete();
            location.reload();
          }}>Erase all data</button>
        </div>
        <div className="tiny dimmer" style={{ marginTop: 8 }}>Backups include the knowledge index, question bank, examinations, attempts and settings (original uploaded files are not included — re-upload them if you need to re-index).</div>
      </Panel>
    </div>
  );
}
