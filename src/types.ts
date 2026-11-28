// ───────────────────────────── NOEMA core data model ─────────────────────────────

export type DocFormat = 'pdf' | 'docx' | 'doc' | 'pptx' | 'ppt' | 'txt' | 'md' | 'rtf' | 'image' | 'html' | 'unknown';
export type DocStatus = 'queued' | 'processing' | 'ready' | 'error';

/** One node of a detected table of contents. level 1 = chapter, 2 = section, 3 = subsection. */
export interface TocNode {
  id: string;
  level: number;
  title: string;
  pageStart: number | null;
  pageEnd: number | null;
  sentenceCount: number;
  excluded?: boolean; // e.g. references / index — skipped by the generator unless explicitly selected
  excludedReason?: string;
  children: TocNode[];
}

export interface DocRecord {
  id: string;
  title: string;
  author: string;
  year: string;
  publisher: string;
  category: string;
  fileName: string;
  format: DocFormat;
  size: number;
  uploadedAt: number;
  updatedAt: number;
  status: DocStatus;
  statusMessage: string;
  progress: number; // 0..1
  archived: boolean;
  pageCount: number | null; // pages / slides in the original
  pagesIndexed: number; // pages that produced text
  pageSource: 'pdf' | 'slides' | 'rendered-breaks' | 'manual-breaks' | 'none';
  pageLabels?: string[]; // printed page labels (PDF) indexed by page-1
  ocrPages: number;
  toc: TocNode[];
  stats: {
    sentences: number;
    words: number;
    concepts: number;
    definitions: number;
    enumerations: number;
    attributions: number;
    examples: number;
    causal: number;
    tables: number;
  };
  warnings: string[];
  tries?: number;
}

export interface StoredFile {
  docId: string;
  blob: Blob;
  name: string;
  type: string;
}

export interface Sentence {
  id: string;
  docId: string;
  idx: number; // order in document
  nodeIds: string[]; // TOC path (chapter, section, subsection)
  page: number | null;
  text: string;
  blockKind: 'para' | 'list' | 'table' | 'heading' | 'caption';
  /** Why this sentence is not quiz material (null = genuine content). */
  noise?: string | null;
}

export type FactKind = 'definition' | 'attribution' | 'enumeration' | 'example' | 'causal' | 'contrast';

export interface Fact {
  id: string;
  docId: string;
  kind: FactKind;
  sentenceIds: string[];
  nodeIds: string[];
  page: number | null;
  // definition
  term?: string;
  definition?: string;
  pattern?: string;
  // attribution
  person?: string;
  work?: string;
  verb?: string;
  // enumeration
  subject?: string;
  head?: string;
  items?: string[];
  // example
  text?: string;
  // causal
  assertion?: string;
  reason?: string;
  connector?: string;
  // contrast
  a?: string;
  b?: string;
}

export type ConceptKind = 'term' | 'theory' | 'person';

export interface Concept {
  id: string;
  docId: string;
  term: string;
  key: string; // normalized
  kind: ConceptKind;
  aliases: string[];
  definitionFactIds: string[];
  definition?: string; // best definition
  definitionSentenceId?: string;
  mentionSentenceIds: string[];
  nodeIds: string[]; // where primarily discussed
  page: number | null;
  salience: number;
  persons: string[]; // associated people
  works: string[]; // for persons: associated works
}

// ───────────────────────────── Questions ─────────────────────────────

export type QFormat = 'mcq' | 'fib' | 'identification' | 'essay';
export type Bloom = 'remember' | 'understand' | 'apply' | 'analyze' | 'evaluate' | 'create';
export const BLOOMS: Bloom[] = ['remember', 'understand', 'apply', 'analyze', 'evaluate', 'create'];
export type Level = 1 | 2 | 3 | 4 | 5 | 6;

export interface SourceRef {
  docId: string;
  docTitle: string;
  nodeIds: string[];
  chapter: string;
  section: string;
  page: number | null;
  pageLabel?: string;
  sentenceIds: string[];
  passage: string;
}

export interface Option {
  id: string; // stable id; letter is assigned at presentation time
  text: string;
  correct: boolean;
  rationale: string;
  conceptId?: string;
}

export interface RubricCriterion {
  id: string;
  name: string;
  description: string;
  points: number;
}

export interface QualityCheck {
  name: string;
  status: 'pass' | 'warn' | 'fail';
  note: string;
}

export interface ItemStats {
  examId: string;
  computedAt: number;
  n: number;
  p: number | null;
  d: number | null;
  recommendation: string;
}

export interface Question {
  id: string;
  format: QFormat;
  approach: string; // generator id, e.g. mcq.definition
  approachLabel: string;
  stem: string;
  options?: Option[]; // MCQ
  answer: string; // canonical answer text (MCQ: correct option text; FIB: answers joined by " | ")
  blanks?: { answer: string; alternatives: string[] }[]; // FIB
  alternatives?: string[]; // identification
  modelAnswer?: string; // essay
  essentialConcepts?: string[];
  rubric?: RubricCriterion[];
  points: number;
  explanation: string;
  conceptTested: string;
  background: string;
  level: Level;
  bloom: Bloom;
  basis: 'direct' | 'inference';
  difficultyPreview: string[];
  difficultyScore: number; // 0..1 generation-time estimate (NOT empirical)
  sources: SourceRef[];
  quality: QualityCheck[];
  hash: string;
  docIds: string[];
  conceptIds: string[];
  tags: string[];
  archived: boolean;
  createdAt: number;
  updatedAt: number;
  usage: { examId: string; at: number }[];
  stats: ItemStats[];
  edited?: boolean;
}

// ───────────────────────────── Exams ─────────────────────────────

export interface Scope {
  docId: string;
  nodeIds: string[]; // empty => whole document
  pageFrom?: number | null;
  pageTo?: number | null;
}

export interface FormatPlan {
  mcq: number;
  fib: number;
  identification: number;
  essay: number;
}

export interface ExamConfig {
  title: string;
  scopes: Scope[];
  topic: string;
  formats: FormatPlan;
  mcqOptions: 4 | 5;
  blanksPerItem: number; // 0 = auto by difficulty
  level: Level;
  levelMix?: Partial<Record<Level, number>>; // optional percentage mix
  bloomMode: 'auto' | 'single' | 'custom';
  bloomSingle: Bloom;
  bloomCustom: Partial<Record<Bloom, number>>; // counts or percents
  bloomCustomUnit: 'count' | 'percent';
  reuseBank: boolean; // allow reusing existing bank items instead of skipping duplicates
  shuffleQuestions: boolean;
  shuffleOptions: boolean;
  timeLimitMin: number; // 0 = none
  passingScore: number; // percent
  maxAttempts: number; // 0 = unlimited
  showAnswerKey: 'immediate' | 'after' | 'never';
  showRationale: boolean;
  showSources: boolean;
  presentation: 'single' | 'all';
  essayPoints: number;
  seed?: number;
}

export interface Exam {
  id: string;
  title: string;
  config: ExamConfig;
  questionIds: string[];
  /** Fixed presentation order of option ids for print/export (balanced answer positions). */
  printOrder: Record<string, string[]>;
  createdAt: number;
  updatedAt: number;
  protocol: 'standard' | 'top1';
  notes: string[];
  blueprintId?: string;
  archived: boolean;
}

export type ExamMode = 'practice' | 'simulation' | 'top1';

export interface ItemScore {
  score: number;
  max: number;
  correct: boolean | null; // null for essays not yet scored
  matchedBy?: string;
  override?: boolean;
}

export interface Attempt {
  id: string;
  examId: string;
  examTitle: string;
  examinee: string;
  mode: ExamMode;
  source: 'app' | 'import';
  startedAt: number;
  submittedAt: number | null;
  timeLimitSec: number;
  elapsedSec: number;
  order: string[]; // question ids in presented order
  optionOrder: Record<string, string[]>;
  responses: Record<string, string | string[]>; // mcq: option id; fib: string[]; identification/essay: string
  flags: string[];
  bookmarks: string[];
  revealed: string[]; // practice: items whose feedback has been shown
  scores: Record<string, ItemScore>;
  total: number;
  max: number;
  percent: number;
  passed: boolean | null;
  status: 'in-progress' | 'submitted';
  current: number;
}

export interface Collection {
  id: string;
  name: string;
  description: string;
  questionIds: string[];
  createdAt: number;
}

export interface BlueprintRow {
  id: string;
  docId: string;
  nodeIds: string[];
  topic: string;
  competency: string;
  weight: number; // percent
  bloom: Partial<Record<Bloom, number>>; // items per bloom (computed or manual)
  items: number;
}

export interface Blueprint {
  id: string;
  title: string;
  subject: string;
  totalItems: number;
  bloomWeights: Record<Bloom, number>; // percent distribution across Bloom levels
  rows: BlueprintRow[];
  format: keyof FormatPlan | 'mixed';
  level: Level;
  createdAt: number;
  updatedAt: number;
}

export interface ActivityEntry {
  id: string;
  at: number;
  code: string; // e.g. CHAPTER EXTRACTION COMPLETE
  message: string;
  level: 'info' | 'ok' | 'warn' | 'error';
}

export interface ExportTemplate {
  id: string;
  name: string;
  institution: string;
  subject: string;
  headerText: string;
  footerText: string;
  instructions: string;
  font: string;
  fontSize: number;
  marginIn: number;
  includeNameLine: boolean;
  includeScoreLine: boolean;
  includeDateLine: boolean;
  includeAnswerSheet: boolean;
  pageNumbers: boolean;
}

export interface Settings {
  id: 'settings';
  difficultyBands: { max: number; label: string }[]; // p-value interpretation
  discriminationBands: { min: number; label: string }[];
  groupFraction: number; // 0.27 default
  nonfunctionalThreshold: number; // distractor selected by < x (proportion)
  distinctnessCap: number; // max similarity of distractor to correct answer
  ocrEnabled: boolean;
  ocrLanguage: string;
  defaultMcqOptions: 4 | 5;
  templates: ExportTemplate[];
  activeTemplateId: string;
  top1SecondsPerItem: number;
  fuzzyThreshold: number;
}
