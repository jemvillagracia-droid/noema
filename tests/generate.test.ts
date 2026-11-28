import 'fake-indexeddb/auto';
import { db } from '../src/db';
import { extractPlain } from '../src/ingest/extract-text';
import { buildStructure } from '../src/ingest/structure';
import { extractKnowledge } from '../src/ingest/knowledge';
import { SAMPLE_TEXT } from '../src/sample/counseling';
import { defaultConfig, generateExam } from '../src/engine/generate';
import type { DocRecord, Level } from '../src/types';

const ex = extractPlain(SAMPLE_TEXT, true);
const { toc, blocks } = buildStructure(ex, 'Sample');
const kn = await extractKnowledge('d1', blocks);
const doc = { id: 'd1', title: 'Counseling Theories', toc, status: 'ready', stats: {} } as unknown as DocRecord;
await db.documents.put(doc);
await db.sentences.bulkPut(kn.sentences); await db.facts.bulkPut(kn.facts); await db.concepts.bulkPut(kn.concepts);

const level = Number(process.argv[2] || 2) as Level;
const ch = process.argv[3] ? [toc[Number(process.argv[3])].id] : [];
const cfg = { ...defaultConfig(), scopes: [{ docId: 'd1', nodeIds: ch }], level, formats: { mcq: Number(process.argv[4] || 10), fib: 3, identification: 3, essay: 2 }, mcqOptions: 4 as const };
const res = await generateExam(cfg);
console.log('NOTES', res.notes, 'shortfall', res.shortfall, res.scopeStats);
for (const q of res.questions) {
  console.log(`\n[${q.format} | ${q.approach} | L${q.level} | ${q.bloom} | score ${q.difficultyScore.toFixed(2)}]`);
  console.log(q.stem);
  q.options?.forEach((o) => console.log(`  ${o.correct ? '*' : ' '} ${o.text}`));
  if (q.format !== 'mcq') console.log('  ANS:', q.answer.slice(0, 150), q.alternatives?.length ? `alts: ${q.alternatives}` : '');
  const warn = q.quality.filter((c) => c.status !== 'pass').map((c) => c.name);
  if (warn.length) console.log('  QC:', warn.join(', '));
  console.log('  SRC:', q.sources[0].chapter, '|', q.sources[0].section, '| p', q.sources[0].page);
}
