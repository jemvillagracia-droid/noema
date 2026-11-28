import { useState } from 'react';
import { db, getSettings } from '../db';
import type { Exam, ExportTemplate, Question } from '../types';
import { answerKey, questionnaire, type DocModel } from '../export/model';
import { toDocx, toPdf } from '../export/render';
import { answerKeyXlsx } from '../export/xlsx';
import { downloadBlob, safeFileName } from '../lib/util';
import { useUI, Loader } from './kit';

export async function activeTemplate(): Promise<ExportTemplate> {
  const s = await getSettings();
  return s.templates.find((t) => t.id === s.activeTemplateId) || s.templates[0];
}

export async function saveModel(model: DocModel, kind: 'docx' | 'pdf', base: string) {
  const blob = kind === 'docx' ? await toDocx(model) : await toPdf(model);
  downloadBlob(blob, `${safeFileName(base)}.${kind}`);
}

export function ExamExports({ exam }: { exam: Exam }) {
  const { toast } = useUI();
  const [busy, setBusy] = useState('');
  const run = async (label: string, fn: (qs: Question[], tpl: ExportTemplate) => Promise<void>) => {
    setBusy(label);
    try {
      const qs = (await db.questions.bulkGet(exam.questionIds)).filter(Boolean) as Question[];
      await fn(qs, await activeTemplate());
      toast('', `${label} downloaded.`, 'ok');
    } catch (e) {
      console.error(e);
      toast('', `Download failed: ${(e as Error).message}`, 'error');
    } finally {
      setBusy('');
    }
  };
  return (
    <div className="col" style={{ gap: 8 }}>
      <div className="row" style={{ gap: 6 }}>
        <span className="small dim" style={{ width: 110 }}>Test paper</span>
        <button className="sm" disabled={!!busy} onClick={() => run('Questionnaire (.docx)', (qs, t) => saveModel(questionnaire(exam, qs, t), 'docx', `${exam.title} - Questionnaire`))}>Word</button>
        <button className="sm" disabled={!!busy} onClick={() => run('Questionnaire (.pdf)', (qs, t) => saveModel(questionnaire(exam, qs, t), 'pdf', `${exam.title} - Questionnaire`))}>PDF</button>
      </div>
      <div className="row" style={{ gap: 6 }}>
        <span className="small dim" style={{ width: 110 }}>Answer key</span>
        <button className="sm" disabled={!!busy} onClick={() => run('Answer key (.docx)', (qs, t) => saveModel(answerKey(exam, qs, t, true), 'docx', `${exam.title} - Answer Key`))}>Word</button>
        <button className="sm" disabled={!!busy} onClick={() => run('Answer key (.pdf)', (qs, t) => saveModel(answerKey(exam, qs, t, true), 'pdf', `${exam.title} - Answer Key`))}>PDF</button>
        <button className="sm" disabled={!!busy} onClick={() => run('Answer key (.xlsx)', async (qs) => downloadBlob(await answerKeyXlsx(exam, qs), `${safeFileName(`${exam.title} - Answer Key`)}.xlsx`))}>Excel</button>
      </div>
      {busy && <div className="status-line"><Loader /> Rendering {busy}…</div>}
      <div className="tiny dimmer">School name, fonts and margins can be changed in Settings.</div>
    </div>
  );
}
