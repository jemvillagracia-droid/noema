import { createDocRecord, enqueue } from '../ingest/pipeline';
import { patchDoc } from '../db';
import { SAMPLE_TEXT, SAMPLE_TITLE } from './counseling';

export async function loadSampleDocument() {
  const file = new File([SAMPLE_TEXT], 'counseling-theories-sample.md', { type: 'text/markdown' });
  const rec = await createDocRecord(file, 'Psychology');
  await patchDoc(rec.id, { author: 'NOEMA demonstration text', year: '2026', title: SAMPLE_TITLE });
  await enqueue(rec.id, { keepTitle: true });
  return rec.id;
}
