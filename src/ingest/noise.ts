// Decides whether a sentence is real subject content (quiz-worthy) or noise:
// meta-text, exercises, questions, captions, copyright, citations, OCR garbage, fragments.
import { wordCount } from '../lib/nlp';

const META = /\b(this (chapter|section|book|text|unit|module|lesson|course|edition|volume)|in this (chapter|section|book|unit|module|lesson|part)|the (next|previous|following|preceding) (chapter|section|unit)|we (will|shall|now|have|begin|turn|discuss|examine|explore|consider|focus|thank)|we'll|you (will|should|may|can|might|need|must)|you'll|let us|let's|as (shown|seen|discussed|mentioned|noted|described|illustrated) (in|above|below|earlier|previously)|see (chapter|section|figure|fig\.|table|page|p\.|box|appendix)|(above|below) (figure|table)|learning (objectives?|outcomes?)|after (reading|studying|completing) this|by the end of this|key (terms|points|takeaways) (for|in) this|answer the following|in your own words|review questions?)\b/i;
const EXERCISE_START = /^(describe|explain|discuss|list|identify|compare|contrast|define|summarize|outline|evaluate|analy[sz]e|name|give|write|answer|consider|think about|reflect|choose|select|match|complete|fill in|circle|true or false|activity|exercise|question|quiz|case study \d)\b/i;
const CAPTION = /^(figure|fig\.?|table|exhibit|source|note|photo|image|chart|graph|box|plate|map|illustration)\s*[\dIVX]+[\d.:-]*/i;
const LEGAL = /(copyright|©|all rights reserved|isbn|issn|printed in|published by|no part of this|permission of the publisher|www\.|https?:\/\/|@\w+\.\w+|\bdoi\b|library of congress)/i;

export function noiseReason(text: string, blockKind: string): string | null {
  const t = text.trim();
  const wc = wordCount(t);
  if (wc < 5) return 'fragment';
  if (wc > 80) return 'run-on';
  if (/\?\s*["”']?$/.test(t)) return 'question';
  if (LEGAL.test(t)) return 'front-matter';
  if (CAPTION.test(t)) return 'caption';
  if (META.test(t)) return 'meta-text';
  if (EXERCISE_START.test(t) && (blockKind === 'list' || /[?:]$/.test(t) || wc < 25)) return 'exercise';
  if (/^\d+\.\s+(what|why|how|which|who|when|explain|describe|discuss|compare)/i.test(t)) return 'exercise';
  if (/^[a-z]/.test(t) && blockKind === 'para') return 'fragment';
  if (blockKind === 'para' && !/[.!?:;"”’)\]]$/.test(t)) return 'incomplete';
  if (/\b(the|a|an|of|to|and|or|from|with|that|which|in|for)$/i.test(t.replace(/[.!?]$/, ''))) return 'incomplete';
  const letters = t.replace(/[^A-Za-z]/g, '').length;
  if (letters / t.length < 0.6) return 'garbled';
  if ((t.match(/\b[a-z]\b/gi) || []).length > wc * 0.35) return 'garbled'; // "c o u r a g e"
  if ((t.match(/\(([A-Z][^()]{1,60}),?\s(19|20)\d{2}[a-z]?\)/g) || []).length >= 3) return 'citation-heavy';
  if (/^(references?|bibliography|index|contents|acknowledg)/i.test(t)) return 'front-matter';
  if (/\.{4,}\s*\d+$/.test(t)) return 'toc';
  return null;
}

/** Remove trailing parenthetical citations so they never leak into options or stems. */
export function stripCitations(t: string): string {
  return t
    .replace(/\s*\((?:see\s+)?(?:[A-Z][A-Za-z'’\-]+(?:\s(?:&|and)\s[A-Z][A-Za-z'’\-]+)?(?:\set al\.)?,?\s(?:19|20)\d{2}[a-z]?(?:,\s*p+\.\s*\d+(?:[-–]\d+)?)?(?:;\s*)?)+\)/g, '')
    .replace(/\s+([.,;:])/g, '$1')
    .replace(/\s{2,}/g, ' ')
    .trim();
}
