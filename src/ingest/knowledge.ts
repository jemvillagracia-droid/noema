// Rule-based knowledge extraction: sentences → definitions, attributions, enumerations,
// examples, causal and contrast statements → a concept lexicon. Fully deterministic.
import nlp from 'compromise';
import type { Concept, ConceptKind, Fact, Sentence } from '../types';
import type { StructuredBlock } from './structure';
import { capFirst, contentTokens, containsTerm, NUMBER_WORDS, splitSentences, STOPWORDS, stripEndPunct, termKey, wordCount } from '../lib/nlp';
import { uid, yieldUI } from '../lib/util';
import { noiseReason, stripCitations } from './noise';
import { stem, tokenize } from '../lib/nlp';

const BAD_START = new Set(
  'this these that those it its they them their there here such some many most all each one both either neither another other others he she his her we our you your i what which who when where why how however although though because if while during after before since unless until also thus therefore hence moreover furthermore finally first second third then now today yet still only even so in on at for from by with as to of'.split(' '),
);
const GENERIC = new Set(
  'result results problem problems goal goals purpose aim answer key idea ideas point points difference differences reason reasons way ways thing things example examples case cases fact issue issues question questions part parts process aspect aspects focus emphasis role effect effects outcome outcomes main following figure table chapter section book author authors study studies research researchers individual individuals person people client clients patient patients therapist counselor teacher student students child children group groups first second last task tasks area areas use type types kind kinds level levels number amount term terms concept concepts theory theories model models approach approaches method methods technique techniques value values work purpose function functions'.split(' '),
);
const HEADS =
  'stages|stage|types|kinds|forms|components|elements|levels|phases|factors|principles|characteristics|features|functions|steps|dimensions|goals|conditions|needs|structures|mechanisms|processes|methods|techniques|approaches|criteria|assumptions|aspects|parts|categories|classes|domains|traits|styles|states|tasks|roles|areas|sources|variables|strategies|skills|models|schools|systems|properties|tenets|pillars|rules|laws|modes|patterns|subtypes|symptoms|signs|qualities|virtues|values|crises|periods|ways';
const ENUM_HEAD_RE = new RegExp(`\\b(${HEADS})\\b`, 'i');
const NUM = '(\\d{1,2}|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)';
const NAME_STOP = new Set(
  'The This That These Those In On At For From By With As To Of However According Chapter Figure Table Section Part Unit Lesson Module Most Many Some When While Although Because Therefore Thus Also Both Each Every Such Another Other Their His Her Its Our Your A An And Or But If Then Today Recent Modern Early Later Western Eastern American European National International Society Association University Journal Theory Therapy Model Approach School Psychology Psychological Behavior Behavioral Cognitive Social Personal Clinical Counseling Freudian Jungian Adlerian Rogerian Similarly Likewise Moreover Furthermore Finally First Second Third'.split(
    ' ',
  ),
);
const PERSON_RE = "((?:[A-Z]\\.\\s?){0,3}[A-Z][a-zà-ÿ]+(?:[-'][A-Z][a-zà-ÿ]+)?(?:\\s+(?:van|von|de|da|del|der|la|le)?\\s?(?:[A-Z]\\.\\s?)*[A-Z][a-zà-ÿ]+(?:[-'][A-Z][a-zà-ÿ]+)?){0,2})";
const CREATE_VERBS = 'developed|proposed|introduced|founded|formulated|coined|created|pioneered|established|originated|conceptualized|devised|constructed|designed|identified|described|outlined|advanced|postulated|theorized|discovered|invented';
const CLAIM_VERBS = 'argued|believed|suggested|stated|contended|asserted|emphasized|emphasised|maintained|held|viewed|posited|claimed|noted|observed|insisted|proposed that|theorized that|believed that';

export interface Extraction {
  sentences: Sentence[];
  facts: Fact[];
  concepts: Concept[];
}

function cleanTerm(t: string): string {
  return stripEndPunct(
    t
      .replace(/^["'“‘(]+|["'”’)]+$/g, '')
      .replace(/^(the|a|an)\s+(term|concept|notion|construct|idea)\s+(of\s+)?/i, '')
      .replace(/^(the|a|an)\s+/i, '')
      .replace(/\s+/g, ' ')
      .trim(),
  );
}

function validTerm(t: string): boolean {
  if (!t || t.length < 2 || t.length > 70) return false;
  if (t.length === 2 && !/^[a-z]{2}$/i.test(t)) return false;
  if (/\b(that|which|who|whom|whose|believed|argued|suggested|stated|noted|emphasized|claimed|showed|found)\b/i.test(t)) return false;
  const words = t.split(/\s+/);
  if (words.length > 7) return false;
  const w0 = words[0].toLowerCase();
  if (BAD_START.has(w0)) return false;
  if (/^\d/.test(t) || /[;:?!|]/.test(t) || /\d/.test(t)) return false;
  if (/^(chapter|section|part|unit|lesson|module|figure|fig|table|page|appendix|exercise|activity|review|summary|introduction|conclusion|objectives?|learning)\b/i.test(t)) return false;
  if (/\b(of|to|for|in|on|with|and|or|the|a|an)$/i.test(t)) return false;
  if (NUMBER_WORDS[w0] !== undefined) return false;
  if (words.length === 1 && GENERIC.has(w0)) return false;
  if (words.every((w) => STOPWORDS.has(w.toLowerCase()) || GENERIC.has(w.toLowerCase()))) return false;
  if (/\b(is|are|was|were|has|have|had|be|been|can|will|would|should|may|might|do|does|did)\b/i.test(t)) return false;
  if (contentTokens(t).length === 0) return false;
  return true;
}

function cleanDef(d: string): string {
  return stripEndPunct(d.replace(/\s*\((?:[A-Z][A-Za-z&.,' ]+,?\s*)?\d{4}[a-z]?(?:;[^)]*)?\)\s*$/, '').replace(/\s+/g, ' ').trim());
}

function validDef(d: string, term: string): boolean {
  const wc = wordCount(d);
  if (wc < 3 || wc > 70) return false;
  if (/^(it|they|this|that|these|he|she)\b/i.test(d)) return false;
  if (/^(a|an|the)\s+(good|important|major|key|big|common|useful|great|significant|critical|central|primary|main|first|second|third|final|basic|new|other|different|similar)\s+(part|way|example|factor|aspect|thing|issue|step|idea|point|reason|goal|feature|component|element|one|area|topic|question|problem)\b/i.test(d)) return false;
  if (/\b(this chapter|this section|you)\b/i.test(d)) return false;
  if (termKey(d) === termKey(term)) return false;
  return true;
}

interface DefHit {
  term: string;
  def: string;
  pattern: string;
  priority: number;
  acronym?: string;
}

export function matchDefinition(sentence: string, blockKind: string, emphasis: string[] = []): DefHit | null {
  const s = stripEndPunct(sentence.replace(/^[•\-–*]\s*/, ''));
  let m: RegExpExecArray | null;
  const T = "([A-Za-z][\\w'’\\-/]*(?:\\s+[\\w'’\\-/]+){0,6}?)";
  const ACR = '(?:\\s*\\(([A-Z][A-Za-z]{1,9})\\))?';
  // P1 is defined as
  if ((m = new RegExp(`^(?:The (?:term|concept|notion) (?:of )?)?${T}${ACR},? (?:is|are|can be|may be) (?:defined|described|understood|conceptualized|characterized) as (.+)$`, 'i').exec(s)))
    return { term: m[1], acronym: m[2], def: m[3], pattern: 'defined-as', priority: 5 };
  // P2 refers to / means
  if ((m = new RegExp(`^(?:The (?:term|concept|notion) (?:of )?)?${T}${ACR},? (?:refers?|referred) to (.+)$`, 'i').exec(s)))
    return { term: m[1], acronym: m[2], def: m[3], pattern: 'refers-to', priority: 5 };
  if ((m = new RegExp(`^(?:The (?:term|word) )?${T}${ACR},? (?:means|denotes|signifies|designates) (.+)$`, 'i').exec(s)))
    return { term: m[1], acronym: m[2], def: m[3], pattern: 'means', priority: 4 };
  // P5 D is called T
  if ((m = /^(.{12,220}?),? (?:is|are) (?:called|termed|known as|referred to as|labell?ed|named) ["'“‘]?([^"'”’,]{3,60})["'”’]?$/i.exec(s)))
    return { term: m[2], def: m[1], pattern: 'is-called', priority: 4 };
  // P6 "... a process called T, in which D"
  if ((m = /\b(a|an|the)\s+([a-z][a-z\- ]{2,40}?)\s+(?:called|termed|known as|referred to as)\s+["'“‘]?([^"'”’,]{3,50}?)["'”’]?,\s*((?:in which|whereby|where|which|that|wherein|by which)\s.{8,})$/i.exec(s)))
    return { term: m[3], def: `${m[1].toLowerCase()} ${m[2]} ${m[4]}`, pattern: 'called-clause', priority: 3 };
  // P7 glossary "Term: definition" / "Term – definition"
  if ((m = /^([A-Z][\w'’\-/ ]{1,60}?)\s*(?::|\s[–—-]\s)\s*(.{10,})$/.exec(s)) && wordCount(m[1]) <= 6) {
    const isEmph = emphasis.some((e) => e.toLowerCase() === m![1].toLowerCase().trim());
    if (blockKind === 'list' || blockKind === 'table' || isEmph || /^[A-Z]/.test(m[2]) || /^(a|an|the)\s/i.test(m[2]))
      return { term: m[1], def: m[2], pattern: 'glossary', priority: isEmph ? 5 : 4 };
  }
  // P4 T is a/an/the D
  if ((m = new RegExp(`^${T}${ACR},? (?:is|are) (a|an|the|one of the) (.+)$`).exec(s))) {
    const term = m[1];
    const def = `${m[3]} ${m[4]}`;
    if (wordCount(term) <= 5 && wordCount(def) >= 5 && !/\b(that|which|who)$/.test(term)) return { term, acronym: m[2], def, pattern: 'is-a', priority: 2 };
  }
  // P8 appositive "T, which is D,"
  if ((m = new RegExp(`^${T}${ACR}, (?:which is|that is|i\\.e\\.,?) (a|an|the) ([^,]{10,}),`, 'i').exec(s)))
    return { term: m[1], acronym: m[2], def: `${m[3]} ${m[4]}`, pattern: 'appositive', priority: 2 };
  return null;
}

function splitItems(list: string, expected: number | null): string[] {
  let parts = list
    .split(/\s*[,;]\s*/)
    .map((p) => p.replace(/^(and|or)\s+/i, '').trim())
    .filter(Boolean);
  const last = parts[parts.length - 1];
  if (last && / (and|or) /.test(last) && (expected === null || parts.length < expected)) {
    const sp = last.split(/ (?:and|or) /);
    if (expected === null || parts.length - 1 + sp.length === expected) parts = [...parts.slice(0, -1), ...sp];
  }
  return parts.map((p) => stripEndPunct(p.replace(/^(the|a|an)\s+/i, '').replace(/^\(?[a-z0-9]\)\s*/i, ''))).filter((p) => p && wordCount(p) <= 8);
}

function personOk(name: string, known: Set<string>, surnames: Set<string>, strong: boolean): boolean {
  const toks = name.split(/\s+/);
  if (toks.some((t) => NAME_STOP.has(t))) return false;
  if (known.has(name)) return true;
  const last = toks[toks.length - 1];
  if (surnames.has(last)) return true;
  if (strong && toks.length >= 1) return true;
  return false;
}

export async function extractKnowledge(docId: string, blocks: StructuredBlock[], progress?: (f: number, msg: string) => void, headings: string[] = []): Promise<Extraction> {
  const sentences: Sentence[] = [];
  const facts: Fact[] = [];
  const sentEmph = new Map<string, string[]>();
  const listLeadIns: { leadIn: Sentence; items: string[]; block: StructuredBlock }[] = [];

  // ── 1. sentences ──
  let idx = 0;
  let prevPara: Sentence | null = null;
  for (const b of blocks) {
    const mk = (raw: string, kind: Sentence['blockKind']): Sentence => {
      const text = stripCitations(raw) || raw;
      const noise = b.excluded ? 'excluded-section' : noiseReason(text, kind);
      const s: Sentence = { id: uid('s'), docId, idx: idx++, nodeIds: b.nodeIds, page: b.page, text, blockKind: kind, noise };
      sentences.push(s);
      if (b.emphasis?.length) sentEmph.set(s.id, b.emphasis);
      return s;
    };
    if (b.kind === 'para' || b.kind === 'caption') {
      let last: Sentence | null = null;
      for (const t of splitSentences(b.text)) if (wordCount(t) >= 2) last = mk(t, b.kind);
      prevPara = last;
    } else if (b.kind === 'list') {
      const items = b.items || [];
      if (prevPara && /:\s*$/.test(prevPara.text)) listLeadIns.push({ leadIn: prevPara, items, block: b });
      for (const it of items) for (const t of splitSentences(it)) if (wordCount(t) >= 2) mk(t, 'list');
      prevPara = null;
    } else if (b.kind === 'table') {
      const rows = b.rows || [];
      for (const r of rows) {
        const cells = r.filter(Boolean);
        if (cells.length === 2 && wordCount(cells[0]) <= 6 && wordCount(cells[1]) >= 4 && !/^(term|concept|definition|description)$/i.test(cells[0])) mk(`${cells[0]}: ${cells[1]}`, 'table');
        else if (cells.join(' ').length > 15) mk(cells.join(' | '), 'table');
      }
      prevPara = null;
    }
  }
  progress?.(0.15, `${sentences.length} sentences indexed`);
  await yieldUI();

  const addFact = (f: Omit<Fact, 'id' | 'docId' | 'nodeIds' | 'page'>, s: Sentence) =>
    facts.push({ id: uid('f'), docId, nodeIds: s.nodeIds, page: s.page, ...f });

  // ── 2. person lexicon (compromise only on candidate sentences) ──
  const known = new Set<string>();
  const surnames = new Set<string>();
  const personCand = sentences.filter((s) => !s.noise).filter((s) =>
    new RegExp(`\\b(${CREATE_VERBS}|${CLAIM_VERBS.replace(/ that/g, '')}|according to|'s theory|by [A-Z])\\b`, 'i').test(s.text) || /\(\d{4}\)/.test(s.text),
  );
  if (personCand.length > 4000) personCand.length = 4000;
  for (let i = 0; i < personCand.length; i++) {
    try {
      for (const p of nlp(personCand[i].text).people().out('array') as string[]) {
        const name = p.replace(/['’]s$/, '').replace(/[,.;:]$/, '').trim();
        if (/^[A-Z]/.test(name) && name.length > 2) {
          known.add(name);
          const toks = name.split(/\s+/);
          if (toks.length >= 2) surnames.add(toks[toks.length - 1]);
        }
      }
    } catch {
      /* ignore tagging failure */
    }
    for (const m of personCand[i].text.matchAll(new RegExp(`${PERSON_RE}\\s*\\((?:\\d{4}[a-z]?|\\d{4}\\s*[–-]\\s*\\d{4})\\)`, 'g'))) {
      const toks = m[1].trim().split(/\s+/);
      if (!toks.some((t) => NAME_STOP.has(t))) {
        known.add(m[1].trim());
        surnames.add(toks[toks.length - 1]);
      }
    }
    if (i % 200 === 0) await yieldUI();
  }
  // full names in the text whose surname is known
  for (const k of [...known]) {
    const toks = k.split(/\s+/);
    if (toks.length >= 2) surnames.add(toks[toks.length - 1]);
  }
  progress?.(0.35, `${known.size} persons recognized`);

  // ── 3. per-sentence patterns ──
  for (let i = 0; i < sentences.length; i++) {
    const s = sentences[i];
    const text = s.text;
    if (s.noise || wordCount(text) > 90) continue;
    // definitions
    const d = matchDefinition(text, s.blockKind, sentEmph.get(s.id));
    if (d) {
      const term = cleanTerm(d.term);
      const def = cleanDef(d.def);
      if (validTerm(term) && validDef(def, term)) {
        addFact({ kind: 'definition', term, definition: def, pattern: d.pattern, sentenceIds: [s.id], items: d.acronym ? [d.acronym] : undefined }, s);
      }
    }
    // attributions
    let m: RegExpExecArray | null;
    const createRe = new RegExp(`^${PERSON_RE}(?:\\s*\\((\\d{4})(?:\\s*[–-]\\s*\\d{4})?[a-z]?\\))?(?:,[^,]{3,80},)? (?:first |later |originally |also )?(${CREATE_VERBS}) (?:the |a |an |his |her |their )?(.{3,120})$`);
    if ((m = createRe.exec(stripEndPunct(text)))) {
      const person = m[1].trim();
      if (personOk(person, known, surnames, !!m[2])) {
        const work = stripEndPunct(m[4].split(/,| (?:in|during|to|which|that|because|while|as|for|when|after|before) /)[0]).replace(/\s*\([A-Z]{2,8}\)$/, '');
        if (wordCount(work) <= 10 && wordCount(work) >= 1 && !/^(that|how|what|why)\b/i.test(work)) addFact({ kind: 'attribution', person, work, verb: m[3], sentenceIds: [s.id] }, s);
      }
    }
    const byRe = new RegExp(`^(?:The |A |An )?([A-Za-z][\\w'’\\- ]{2,70}?),? (?:was|were|is|are|had been|has been) (?:first |originally |later )?(?:developed|proposed|introduced|founded|formulated|coined|created|pioneered|established|originated|devised|conceptualized|described) by ${PERSON_RE}`);
    if ((m = byRe.exec(text))) {
      const person = m[2].trim();
      const work = cleanTerm(m[1]);
      if (personOk(person, known, surnames, true) && validTerm(work)) addFact({ kind: 'attribution', person, work, verb: 'developed', sentenceIds: [s.id] }, s);
    }
    const claimRe = new RegExp(`^(?:According to ${PERSON_RE}(?:\\s*\\([\\d–-]{4,9}\\))?, (.{15,})|${PERSON_RE}(?:\\s*\\([\\d–-]{4,9}\\))? (?:${CLAIM_VERBS}) (?:that )?(.{15,}))$`);
    if ((m = claimRe.exec(stripEndPunct(text)))) {
      const person = (m[1] || m[3]).trim();
      const claim = (m[2] || m[4]).trim();
      if (personOk(person, known, surnames, false) && wordCount(claim) <= 45) addFact({ kind: 'attribution', person, work: claim, verb: 'claim', sentenceIds: [s.id] }, s);
    }
    const possRe = new RegExp(`${PERSON_RE}['’]s ((?:[a-z]+[- ]){0,3}(?:theory|therapy|model|approach|hierarchy|concept|stages|principle|law|notion|perspective|framework) (?:of [a-z][a-z\\- ]{2,40})?)`, 'g');
    for (const pm of text.matchAll(possRe)) {
      const person = pm[1].trim();
      if (personOk(person, known, surnames, false)) addFact({ kind: 'attribution', person, work: stripEndPunct(pm[2]), verb: 'associated', sentenceIds: [s.id] }, s);
    }
    // enumerations in running text
    const enumA = new RegExp(`^(?:The |There are |These )?${NUM} (?:main |major |basic |primary |key |fundamental |principal |distinct |general |core |essential |important |psychosexual |developmental )?((?:[a-z][a-z\\-]* ){0,3}(?:${HEADS}))\\b(?: of ([^:]{3,80}?))? (?:are|include|consist of|were|is|comprise|are as follows)[:,]? (.+)$`, 'i');
    const enumB = new RegExp(`^(?:The )?(.{3,80}?) (?:has|have|involves|involve|includes|include|consists of|consist of|comprises|is composed of|are composed of) ${NUM} (?:main |major |basic |key |distinct )?((?:[a-z][a-z\\-]* ){0,3}(?:${HEADS}))\\b[:,]? (.+)$`, 'i');
    const enumC = new RegExp(`^(?:The )?(.{3,80}?) (?:includes?|consists? of|comprises?|encompasses|is composed of|can be (?:divided|classified|categorized|grouped|broken down) into|is (?:divided|classified|categorized) into|are (?:divided|classified|categorized) into)[:]? (.+)$`, 'i');
    let en: { subject: string; head: string; items: string[] } | null = null;
    if ((m = enumA.exec(stripEndPunct(text)))) {
      const n = /^\d+$/.test(m[1]) ? Number(m[1]) : NUMBER_WORDS[m[1].toLowerCase()];
      const items = splitItems(m[4], n);
      if (items.length >= 2 && Math.abs(items.length - n) <= 0) en = { subject: m[3] ? cleanTerm(m[3]) : '', head: m[2].toLowerCase(), items };
    } else if ((m = enumB.exec(stripEndPunct(text)))) {
      const n = /^\d+$/.test(m[2]) ? Number(m[2]) : NUMBER_WORDS[m[2].toLowerCase()];
      const items = splitItems(m[4], n);
      if (items.length === n) en = { subject: cleanTerm(m[1]), head: m[3].toLowerCase(), items };
    } else if ((m = enumC.exec(stripEndPunct(text)))) {
      const items = splitItems(m[2], null);
      const subject = cleanTerm(m[1]);
      if (items.length >= 3 && validTerm(subject) && items.every((x) => wordCount(x) <= 6)) en = { subject, head: 'components', items };
    }
    if (en) addFact({ kind: 'enumeration', subject: en.subject, head: en.head, items: en.items, sentenceIds: [s.id] }, s);
    // causal
    const t2 = stripEndPunct(text);
    if ((m = /^(.{25,}?),? because (?:of )?(.{15,})$/i.exec(t2))) addFact({ kind: 'causal', assertion: m[1], reason: m[2], connector: 'because', sentenceIds: [s.id] }, s);
    else if ((m = /^Because (?:of )?(.{15,}?), (.{25,})$/i.exec(t2))) addFact({ kind: 'causal', assertion: capFirst(m[2]), reason: m[1], connector: 'because', sentenceIds: [s.id] }, s);
    else if ((m = /^(.{25,}?);\s*(?:therefore|thus|consequently|hence|as a result),?\s+(.{20,})$/i.exec(t2))) addFact({ kind: 'causal', assertion: capFirst(m[2]), reason: m[1], connector: 'therefore', sentenceIds: [s.id] }, s);
    else if ((m = /^As a result of (.{10,}?), (.{25,})$/i.exec(t2))) addFact({ kind: 'causal', assertion: capFirst(m[2]), reason: m[1], connector: 'as a result of', sentenceIds: [s.id] }, s);
    // contrast
    if ((m = /^(?:Unlike|In contrast to|Contrary to) ([^,]{3,80}), (.{20,})$/i.exec(t2))) addFact({ kind: 'contrast', a: cleanTerm(m[1]), b: m[2], text: s.text, sentenceIds: [s.id] }, s);
    else if ((m = /^(.{25,}?),? whereas (.{20,})$/i.exec(t2))) addFact({ kind: 'contrast', a: m[1], b: m[2], text: s.text, sentenceIds: [s.id] }, s);
    if (i % 300 === 0) {
      progress?.(0.35 + 0.35 * (i / sentences.length), `Scanning statements ${i}/${sentences.length}`);
      await yieldUI();
    }
  }

  // enumerations from lead-in + bullet list, and glossary definitions inside list items
  for (const { leadIn, items, block } of listLeadIns) {
    if (block.excluded || /^(answer|consider|discuss|describe|explain|list)\b/i.test(leadIn.text)) continue;
    const lead = leadIn.text.replace(/:\s*$/, '');
    const labels = items.map((it) => {
      const lm = /^([^:–—.]{2,60}?)\s*(?::|\s[–—-]\s|\.\s)\s*(.+)$/.exec(it);
      return lm && wordCount(lm[1]) <= 6 ? stripEndPunct(lm[1]) : wordCount(it) <= 8 ? stripEndPunct(it) : '';
    });
    if (labels.length >= 2 && labels.every(Boolean)) {
      const hm = new RegExp(`(?:the )?(?:${NUM} )?((?:[a-z]+ ){0,2}(?:${HEADS}))(?: of ([^,]{3,80}))?`, 'i').exec(lead);
      const head = hm ? hm[2].toLowerCase() : ENUM_HEAD_RE.exec(lead)?.[1]?.toLowerCase() || 'components';
      const subject = hm?.[3] ? cleanTerm(hm[3]) : cleanTerm(lead.replace(/^(the following|these|there are|they are|it includes?)\s*/i, '').replace(/\b(are|include|includes|is)\b.*$/i, ''));
      const s0 = sentences.find((x) => x.id === leadIn.id)!;
      addFact({ kind: 'enumeration', subject: wordCount(subject) <= 10 ? subject : '', head, items: labels, sentenceIds: [s0.id] }, { ...s0, nodeIds: block.nodeIds, page: block.page });
    }
  }

  // examples: "For example, ..." following a definition, or "An example of T is ..."
  const defBySentence = new Map(facts.filter((f) => f.kind === 'definition').map((f) => [f.sentenceIds[0], f]));
  for (let i = 0; i < sentences.length; i++) {
    const s = sentences[i];
    const t = s.text;
    if (s.noise) continue;
    let m: RegExpExecArray | null;
    if ((m = /^(?:A (?:classic |common |typical |good )?example of|An example of|An illustration of) ([^,]{3,60}?) (?:is|would be|can be seen (?:in|when)|occurs when) (.{15,})$/i.exec(stripEndPunct(t)))) {
      const term = cleanTerm(m[1]);
      if (validTerm(term)) addFact({ kind: 'example', term, text: capFirst(m[2]), sentenceIds: [s.id] }, s);
      continue;
    }
    if (/^(For example|For instance|To illustrate|As an example|E\.g\.)[,:]?\s/i.test(t) && i > 0) {
      const prev = sentences[i - 1];
      const def = defBySentence.get(prev.id) || (i > 1 ? defBySentence.get(sentences[i - 2].id) : undefined);
      if (def && prev.nodeIds.join() === s.nodeIds.join()) {
        addFact({ kind: 'example', term: def.term, text: capFirst(t.replace(/^(For example|For instance|To illustrate|As an example|E\.g\.)[,:]?\s*/i, '')), sentenceIds: [s.id] }, s);
      }
    }
  }
  progress?.(0.75, `${facts.length} knowledge facts extracted`);
  await yieldUI();

  // ── 4. concept lexicon ──
  const concepts = new Map<string, Concept>();
  const sentById = new Map(sentences.map((s) => [s.id, s]));
  const kindOf = (term: string): ConceptKind => (/\b(theory|therapy|model|approach|perspective|school|paradigm|law|principle|hierarchy|analysis|framework|psychology|ism)\b|ism$/i.test(term) ? 'theory' : 'term');
  const getConcept = (term: string, kind?: ConceptKind, s?: Sentence): Concept => {
    const key = termKey(term);
    let c = concepts.get(key);
    if (!c) {
      c = {
        id: uid('c'), docId, term, key, kind: kind || kindOf(term), aliases: [], definitionFactIds: [], mentionSentenceIds: [], nodeIds: s?.nodeIds || [], page: s?.page ?? null,
        salience: 0, persons: [], works: [],
      };
      concepts.set(key, c);
    } else if (kind === 'person') c.kind = 'person';
    return c;
  };
  const defPriority: Record<string, number> = { 'defined-as': 5, 'refers-to': 5, means: 4, 'is-called': 4, glossary: 4, 'called-clause': 3, 'is-a': 2, appositive: 2 };
  for (const f of facts.filter((f) => f.kind === 'definition')) {
    const s = sentById.get(f.sentenceIds[0])!;
    const c = getConcept(f.term!, undefined, s);
    c.definitionFactIds.push(f.id);
    if (f.items?.[0] && !c.aliases.includes(f.items[0])) c.aliases.push(f.items[0]);
    const cur = c.definition ? facts.find((x) => x.id === c.definitionFactIds[0]) : undefined;
    const better = !c.definition || (defPriority[f.pattern!] || 0) > (defPriority[cur?.pattern || ''] || 0) || ((defPriority[f.pattern!] || 0) === (defPriority[cur?.pattern || ''] || 0) && Math.abs(wordCount(f.definition!) - 18) < Math.abs(wordCount(c.definition!) - 18));
    if (better) {
      c.definition = f.definition;
      c.definitionSentenceId = s.id;
      c.nodeIds = s.nodeIds;
      c.page = s.page;
      // keep the chosen definition fact first
      c.definitionFactIds = [f.id, ...c.definitionFactIds.filter((x) => x !== f.id)];
    }
  }
  // persons and their works
  for (const f of facts.filter((f) => f.kind === 'attribution')) {
    const s = sentById.get(f.sentenceIds[0])!;
    const p = getConcept(f.person!, 'person', s);
    if (f.verb !== 'claim' && !p.works.includes(f.work!)) p.works.push(f.work!);
    if (f.verb !== 'claim' && validTerm(f.work!)) {
      const w = getConcept(f.work!, undefined, s);
      if (!w.persons.includes(f.person!)) w.persons.push(f.person!);
    }
  }
  // merge surname-only person entries into full names ("Ellis" → "Albert Ellis")
  const persons = [...concepts.values()].filter((c) => c.kind === 'person');
  for (const p of persons) {
    if (p.term.includes(' ')) continue;
    const full = persons.find((q) => q !== p && q.term.includes(' ') && q.term.split(/\s+/).pop() === p.term);
    if (!full) continue;
    full.works.push(...p.works.filter((w) => !full.works.includes(w)));
    if (!full.aliases.includes(p.term)) full.aliases.push(p.term);
    concepts.delete(p.key);
  }
  for (const c of concepts.values()) {
    if (c.kind !== 'person' && c.persons.length) {
      c.persons = c.persons.map((n) => persons.find((q) => q.term.includes(' ') && q.term.split(/\s+/).pop() === n)?.term || n);
    }
  }
  // persons named with full names should also be found by surname
  for (const p of [...concepts.values()].filter((c) => c.kind === 'person' && c.term.includes(' '))) {
    const sur = p.term.split(/\s+/).pop()!;
    if (!p.aliases.includes(sur) && ![...concepts.values()].some((c) => c !== p && c.kind === 'person' && c.term.endsWith(' ' + sur))) p.aliases.push(sur);
  }
  // acronyms "Cognitive Behavioral Therapy (CBT)"
  for (const s of sentences) {
    for (const m of s.text.matchAll(/((?:[A-Za-z][a-z]+[- ]){1,5}[A-Za-z][a-z]+) \(([A-Z]{2,7})\)/g)) {
      const words = m[1].split(/[- ]/);
      // keep only the trailing words that spell the acronym
      const n = Math.min(words.length, m[2].length);
      const tail = words.slice(words.length - n).join(' ');
      m[1] = tail;
      const initials = words.slice(words.length - n).map((w) => w[0].toUpperCase()).join('');
      if (initials === m[2] || m[2].startsWith(initials.slice(0, 2))) {
        const existing = [...concepts.values()].find((c) => termKey(c.term).endsWith(termKey(tail)) && termKey(tail).length > 3);
        const c = existing || getConcept(tail, undefined, s);
        if (!c.aliases.includes(m[2])) c.aliases.push(m[2]);
      }
    }
  }
  // emphasis & enumeration items & short section headings → candidates
  const candidate = new Map<string, { term: string; s: Sentence; boost: number }>();
  for (const s of sentences) for (const e of sentEmph.get(s.id) || []) {
    const t = cleanTerm(e);
    if (validTerm(t) && wordCount(t) <= 5 && containsTerm(s.text, t)) candidate.set(termKey(t), { term: t, s, boost: 1.3 });
  }
  for (const f of facts.filter((f) => f.kind === 'enumeration')) {
    const s = sentById.get(f.sentenceIds[0])!;
    for (const it of f.items!) if (validTerm(cleanTerm(it)) && wordCount(it) <= 5) candidate.set(termKey(it), candidate.get(termKey(it)) || { term: cleanTerm(it), s, boost: 1.1 });
    if (f.subject && validTerm(f.subject) && wordCount(f.subject) <= 6) candidate.set(termKey(f.subject), candidate.get(termKey(f.subject)) || { term: f.subject, s, boost: 1.1 });
  }
  for (const [key, cnd] of candidate) if (!concepts.has(key)) getConcept(cnd.term, undefined, cnd.s).salience = cnd.boost;

  // ── 5. mentions (inverted index) & importance ──
  const postings = new Map<string, number[]>();
  sentences.forEach((s, i) => {
    for (const w of new Set(tokenize(s.text).map(stem))) (postings.get(w) || postings.set(w, []).get(w)!).push(i);
  });
  const headingText = headings.map((h) => h.toLowerCase());
  const defPri: Record<string, number> = { 'defined-as': 5, 'refers-to': 5, means: 4, 'is-called': 4, glossary: 4, 'called-clause': 3, 'is-a': 2, appositive: 2 };
  const factById = new Map(facts.map((f) => [f.id, f]));
  const list = [...concepts.values()];
  const N = Math.max(1, sentences.length);
  for (let ci = 0; ci < list.length; ci++) {
    const c = list[ci];
    const emphBoost = c.salience || 1;
    for (const needle of [c.term, ...c.aliases].filter((x) => x.length >= 2)) {
      const toks = tokenize(needle).map(stem).filter((w) => !STOPWORDS.has(w));
      if (!toks.length) continue;
      // scan only sentences containing the rarest token of the term
      const rare = toks.map((w) => postings.get(w) || []).sort((a, b) => a.length - b.length)[0];
      for (const i of rare) if (containsTerm(sentences[i].text, needle)) c.mentionSentenceIds.push(sentences[i].id);
    }
    c.mentionSentenceIds = [...new Set(c.mentionSentenceIds)];
    if (!c.definition && c.mentionSentenceIds.length) {
      const counts = new Map<string, { n: number; s: Sentence }>();
      for (const id of c.mentionSentenceIds) {
        const s = sentById.get(id)!;
        if (s.noise) continue;
        const k = s.nodeIds.join('>');
        const e = counts.get(k) || { n: 0, s };
        e.n++;
        counts.set(k, e);
      }
      const best = [...counts.values()].sort((a, b) => b.n - a.n)[0];
      if (best) {
        c.nodeIds = best.s.nodeIds;
        c.page = best.s.page;
      }
    }
    // importance: how central is this concept to the text?
    const pri = c.definitionFactIds.length ? defPri[factById.get(c.definitionFactIds[0])?.pattern || ''] || 0 : 0;
    const inHeading = headingText.some((h) => containsTerm(h, c.term)) ? 2 : 0;
    const emph = emphBoost > 1 ? 1.5 : 0;
    const contentMentions = c.mentionSentenceIds.filter((id) => !sentById.get(id)?.noise).length;
    let imp = pri + inHeading + emph + Math.log(1 + contentMentions) + (c.aliases.length ? 0.5 : 0) + (c.kind === 'person' && c.works.length ? 2.5 : 0) + (c.persons.length ? 1 : 0);
    // a single everyday word without a strong definition is usually not a key concept
    const words = c.term.split(/\s+/);
    if (words.length === 1 && c.kind !== 'person' && /^[a-z]/.test(c.term) && pri < 4 && !inHeading) {
      const df = (postings.get(stem(c.term.toLowerCase()))?.length || 0) / N;
      if (df > 0.02) imp *= 0.35;
    }
    if (c.definition && wordCount(c.definition) > 45) imp -= 1;
    c.salience = Math.max(0, imp);
    if (ci % 50 === 0) {
      progress?.(0.8 + 0.18 * (ci / list.length), `Indexing concept mentions ${ci}/${list.length}`);
      await yieldUI();
    }
  }
  // keep only concepts that carry real knowledge
  const finalConcepts = list.filter(
    (c) => c.mentionSentenceIds.length > 0 && (c.definition || (c.kind === 'person' && (c.works.length || c.mentionSentenceIds.length >= 2)) || c.persons.length || (c.mentionSentenceIds.length >= 3 && c.salience >= 2.5)),
  );
  progress?.(1, `${finalConcepts.length} concepts in lexicon`);
  return { sentences, facts, concepts: finalConcepts };
}
