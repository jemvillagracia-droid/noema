import Dexie, { type Table } from 'dexie';
import type {
  ActivityEntry, Attempt, Blueprint, Collection, Concept, DocRecord, Exam, Fact, Question, Sentence, Settings, StoredFile,
} from './types';
import { uid } from './lib/util';

export class NoemaDB extends Dexie {
  documents!: Table<DocRecord, string>;
  files!: Table<StoredFile, string>;
  sentences!: Table<Sentence, string>;
  facts!: Table<Fact, string>;
  concepts!: Table<Concept, string>;
  questions!: Table<Question, string>;
  exams!: Table<Exam, string>;
  attempts!: Table<Attempt, string>;
  collections!: Table<Collection, string>;
  blueprints!: Table<Blueprint, string>;
  settings!: Table<Settings, string>;
  activity!: Table<ActivityEntry, string>;

  constructor() {
    super('noema');
    this.version(1).stores({
      documents: 'id, status, uploadedAt, archived',
      files: 'docId',
      sentences: 'id, docId, *nodeIds, page, [docId+idx]',
      facts: 'id, docId, kind, *nodeIds',
      concepts: 'id, docId, key, kind',
      questions: 'id, format, level, bloom, hash, *docIds, *conceptIds, *tags, archived, createdAt',
      exams: 'id, createdAt, archived',
      attempts: 'id, examId, examinee, status, submittedAt',
      collections: 'id, createdAt',
      blueprints: 'id, updatedAt',
      settings: 'id',
      activity: 'id, at',
    });
  }
}

export const db = new NoemaDB();

export const DEFAULT_TEMPLATE_ID = 'tpl-default';

export function defaultSettings(): Settings {
  return {
    id: 'settings',
    difficultyBands: [
      { max: 0.2, label: 'Very Difficult' },
      { max: 0.4, label: 'Difficult' },
      { max: 0.6, label: 'Moderate' },
      { max: 0.8, label: 'Easy' },
      { max: 1.0, label: 'Very Easy' },
    ],
    discriminationBands: [
      { min: 0.4, label: 'Very Good' },
      { min: 0.3, label: 'Good' },
      { min: 0.2, label: 'Marginal' },
      { min: 0.0, label: 'Poor' },
      { min: -Infinity, label: 'Potentially Defective' },
    ],
    groupFraction: 0.27,
    nonfunctionalThreshold: 0.05,
    distinctnessCap: 0.8,
    ocrEnabled: true,
    ocrLanguage: 'eng',
    defaultMcqOptions: 4,
    templates: [
      {
        id: DEFAULT_TEMPLATE_ID,
        name: 'Standard Examination',
        institution: 'Institution Name',
        subject: '',
        headerText: '',
        footerText: 'NOEMA — The Instrumentality of Knowledge',
        instructions:
          'Read each item carefully. For multiple-choice items, choose the single best answer. Write clearly and legibly. Erasures may invalidate an answer.',
        font: 'Times New Roman',
        fontSize: 11,
        marginIn: 1,
        includeNameLine: true,
        includeScoreLine: true,
        includeDateLine: true,
        includeAnswerSheet: true,
        pageNumbers: true,
      },
    ],
    activeTemplateId: DEFAULT_TEMPLATE_ID,
    top1SecondsPerItem: 60,
    fuzzyThreshold: 0.85,
  };
}

export async function getSettings(): Promise<Settings> {
  const s = await db.settings.get('settings');
  if (s) {
    // forward-compatible merge
    const d = defaultSettings();
    return { ...d, ...s, discriminationBands: s.discriminationBands.map((b) => ({ ...b, min: b.min ?? -Infinity })) };
  }
  const d = defaultSettings();
  await db.settings.put(d);
  return d;
}

export async function saveSettings(s: Settings) {
  await db.settings.put(s);
}

export async function logActivity(code: string, message: string, level: ActivityEntry['level'] = 'info') {
  await db.activity.put({ id: uid('act'), at: Date.now(), code, message, level });
  const count = await db.activity.count();
  if (count > 400) {
    const old = await db.activity.orderBy('at').limit(count - 400).primaryKeys();
    await db.activity.bulkDelete(old);
  }
}

/** Remove a document and all derived knowledge. Questions are kept unless removeQuestions is true. */
export async function deleteDocument(docId: string, removeQuestions: boolean) {
  await db.transaction('rw', [db.documents, db.files, db.sentences, db.facts, db.concepts, db.questions], async () => {
    await db.documents.delete(docId);
    await db.files.delete(docId);
    await db.sentences.where('docId').equals(docId).delete();
    await db.facts.where('docId').equals(docId).delete();
    await db.concepts.where('docId').equals(docId).delete();
    if (removeQuestions) await db.questions.where('docIds').equals(docId).delete();
  });
}

export async function exportBackup(): Promise<Blob> {
  const dump: Record<string, unknown[]> = {};
  for (const t of db.tables) {
    if (t.name === 'files') continue; // original binaries are not included (size)
    dump[t.name] = await t.toArray();
  }
  return new Blob([JSON.stringify({ app: 'NOEMA', version: 1, exportedAt: Date.now(), data: dump })], {
    type: 'application/json',
  });
}

export async function importBackup(file: File) {
  const json = JSON.parse(await file.text());
  if (json.app !== 'NOEMA' || !json.data) throw new Error('Not a NOEMA backup file.');
  await db.transaction('rw', db.tables, async () => {
    for (const t of db.tables) {
      const rows = json.data[t.name];
      if (Array.isArray(rows)) await t.bulkPut(rows);
    }
  });
}

/** Typed-loosely patch helper (Dexie's update typing recurses on the TOC tree). */
export function patchDoc(id: string, patch: Partial<DocRecord>) {
  return (db.documents as unknown as { update: (k: string, p: object) => Promise<number> }).update(id, patch);
}
