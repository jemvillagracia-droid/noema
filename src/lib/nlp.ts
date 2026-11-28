// Deterministic, rule-based natural-language utilities. No ML / LLM involved.

export const STOPWORDS = new Set(
  `a about above after again against all also am an and any are aren't as at be because been before being below between both but by can
cannot could couldn't did didn't do does doesn't doing don't down during each either few for from further had hadn't has hasn't have haven't
having he he'd he'll he's her here here's hers herself him himself his how how's however i i'd i'll i'm i've if in into is isn't it it's its
itself let's may me might more most much must mustn't my myself neither no nor not of off often on once one only or other ought our ours
ourselves out over own per rather same shall she she'd she'll she's should shouldn't since so some such than that that's the their theirs them
themselves then there there's therefore these they they'd they'll they're they've this those though through thus to too toward towards under
until up upon us very via was wasn't we we'd we'll we're we've were weren't what what's when when's where where's whether which while who
who's whom whose why why's will with within without won't would wouldn't yet you you'd you'll you're you've your yours yourself yourselves
e.g i.e etc vs also another many several various certain usually generally typically often sometimes always never every same`
    .split(/\s+/)
    .filter(Boolean),
);

export const NUMBER_WORDS: Record<string, number> = {
  two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
};

const ABBREVIATIONS = new Set(
  'mr mrs ms dr prof sr jr st vs etc e.g i.e al fig figs eq no vol pp p ch sec ed eds inc ltd co corp dept univ approx cf ca resp viz u.s u.k a.m p.m jan feb mar apr jun jul aug sep sept oct nov dec'
    .split(' '),
);

export function normalizeSpace(s: string): string {
  return s.replace(/­/g, '').replace(/[‘’ʼ]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, ' ').trim();
}

/** Split running text into sentences, respecting common abbreviations, initials, and decimals. */
export function splitSentences(text: string): string[] {
  const t = normalizeSpace(text);
  if (!t) return [];
  const out: string[] = [];
  let start = 0;
  const re = /([.!?])(["')\]]*)\s+(?=["'(\[]?[A-Z0-9])/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(t))) {
    const end = m.index + m[1].length + m[2].length;
    const before = t.slice(start, m.index);
    const lastWord = (before.match(/([A-Za-z.]+)$/)?.[1] || '').toLowerCase();
    if (m[1] === '.') {
      if (ABBREVIATIONS.has(lastWord) || ABBREVIATIONS.has(lastWord.replace(/\.$/, ''))) continue;
      if (/^[a-z]$/i.test(lastWord)) continue; // initials "B. F. Skinner"
      if (/(^|\.)[a-z]\.[a-z]$/i.test(lastWord)) continue; // e.g / i.e forms
      if (/\bet al$/i.test(before)) continue;
    }
    const s = t.slice(start, end).trim();
    if (s) out.push(s);
    start = end;
  }
  const tail = t.slice(start).trim();
  if (tail) out.push(tail);
  // merge fragments that are too short to stand alone
  const merged: string[] = [];
  for (const s of out) {
    if (merged.length && s.length < 12 && !/[.!?]$/.test(merged[merged.length - 1])) merged[merged.length - 1] += ' ' + s;
    else merged.push(s);
  }
  return merged;
}

export function tokenize(s: string): string[] {
  return s.toLowerCase().match(/[a-z0-9]+(?:['-][a-z0-9]+)*/g) || [];
}

export function contentTokens(s: string): string[] {
  return tokenize(s).filter((w) => !STOPWORDS.has(w) && w.length > 1 && !/^\d+$/.test(w));
}

// ── Porter stemmer (compact implementation of the 1980 algorithm) ──
const step2list: Record<string, string> = {
  ational: 'ate', tional: 'tion', enci: 'ence', anci: 'ance', izer: 'ize', bli: 'ble', alli: 'al', entli: 'ent', eli: 'e', ousli: 'ous',
  ization: 'ize', ation: 'ate', ator: 'ate', alism: 'al', iveness: 'ive', fulness: 'ful', ousness: 'ous', aliti: 'al', iviti: 'ive', biliti: 'ble', logi: 'log',
};
const step3list: Record<string, string> = { icate: 'ic', ative: '', alize: 'al', iciti: 'ic', ical: 'ic', ful: '', ness: '' };
const c = '[^aeiou]', v = '[aeiouy]', C = c + '[^aeiouy]*', V = v + '[aeiou]*';
const mgr0 = new RegExp('^(' + C + ')?' + V + C), meq1 = new RegExp('^(' + C + ')?' + V + C + '(' + V + ')?$');
const mgr1 = new RegExp('^(' + C + ')?' + V + C + V + C), s_v = new RegExp('^(' + C + ')?' + v);
const stemCache = new Map<string, string>();
export function stem(w0: string): string {
  if (w0.length < 3) return w0;
  const cached = stemCache.get(w0);
  if (cached) return cached;
  let w = w0;
  let fp: RegExpExecArray | null, re: RegExp, re2: RegExp, re3: RegExp, re4: RegExp, stemPart: string, suffix: string;
  const firstch = w[0];
  if (firstch === 'y') w = 'Y' + w.slice(1);
  re = /^(.+?)(ss|i)es$/; re2 = /^(.+?)([^s])s$/;
  if (re.test(w)) w = w.replace(re, '$1$2');
  else if (re2.test(w)) w = w.replace(re2, '$1$2');
  re = /^(.+?)eed$/; re2 = /^(.+?)(ed|ing)$/;
  if ((fp = re.exec(w))) { if (mgr0.test(fp[1])) w = w.slice(0, -1); }
  else if ((fp = re2.exec(w))) {
    stemPart = fp[1];
    if (s_v.test(stemPart)) {
      w = stemPart;
      re2 = /(at|bl|iz)$/; re3 = /([^aeiouylsz])\1$/; re4 = new RegExp('^' + C + v + '[^aeiouwxy]$');
      if (re2.test(w)) w = w + 'e';
      else if (re3.test(w)) w = w.slice(0, -1);
      else if (re4.test(w)) w = w + 'e';
    }
  }
  re = /^(.+?)y$/;
  if ((fp = re.exec(w)) && s_v.test(fp[1])) w = fp[1] + 'i';
  re = /^(.+?)(ational|tional|enci|anci|izer|bli|alli|entli|eli|ousli|ization|ation|ator|alism|iveness|fulness|ousness|aliti|iviti|biliti|logi)$/;
  if ((fp = re.exec(w)) && mgr0.test(fp[1])) w = fp[1] + step2list[fp[2]];
  re = /^(.+?)(icate|ative|alize|iciti|ical|ful|ness)$/;
  if ((fp = re.exec(w)) && mgr0.test(fp[1])) w = fp[1] + step3list[fp[2]];
  re = /^(.+?)(al|ance|ence|er|ic|able|ible|ant|ement|ment|ent|ou|ism|ate|iti|ous|ive|ize)$/; re2 = /^(.+?)(s|t)(ion)$/;
  if ((fp = re.exec(w))) { if (mgr1.test(fp[1])) w = fp[1]; }
  else if ((fp = re2.exec(w))) { stemPart = fp[1] + fp[2]; if (mgr1.test(stemPart)) w = stemPart; }
  re = /^(.+?)e$/;
  if ((fp = re.exec(w))) {
    stemPart = fp[1];
    re2 = new RegExp('^' + C + v + '[^aeiouwxy]$');
    if (mgr1.test(stemPart) || (meq1.test(stemPart) && !re2.test(stemPart))) w = stemPart;
  }
  re = /ll$/;
  if (re.test(w) && mgr1.test(w)) w = w.slice(0, -1);
  if (firstch === 'y') w = 'y' + w.slice(1);
  suffix = '';
  void suffix;
  stemCache.set(w0, w);
  return w;
}

export function stems(s: string): string[] {
  return contentTokens(s).map(stem);
}

/** Normalized key used to compare terms/answers. */
export function termKey(s: string): string {
  return tokenize(s.replace(/^(the|a|an)\s+/i, ''))
    .filter((w) => !['the', 'a', 'an'].includes(w))
    .map(stem)
    .join(' ');
}

export function normAnswer(s: string): string {
  return s
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/[^a-z0-9' ]+/g, ' ')
    .replace(/\b(the|a|an)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// ── Vector space similarity ──
export type Vec = Map<string, number>;

export class Idf {
  df = new Map<string, number>();
  n = 0;
  add(text: string) {
    this.n++;
    for (const s of new Set(stems(text))) this.df.set(s, (this.df.get(s) || 0) + 1);
  }
  idf(s: string) {
    return Math.log((this.n + 1) / ((this.df.get(s) || 0) + 1)) + 1;
  }
  vec(text: string): Vec {
    const v: Vec = new Map();
    for (const s of stems(text)) v.set(s, (v.get(s) || 0) + 1);
    for (const [k, tf] of v) v.set(k, (1 + Math.log(tf)) * this.idf(k));
    return v;
  }
}

export function cosine(a: Vec, b: Vec): number {
  if (!a.size || !b.size) return 0;
  let dot = 0, na = 0, nb = 0;
  for (const [, x] of a) na += x * x;
  for (const [, y] of b) nb += y * y;
  const [small, big] = a.size < b.size ? [a, b] : [b, a];
  for (const [k, x] of small) {
    const y = big.get(k);
    if (y) dot += x * y;
  }
  return dot / (Math.sqrt(na) * Math.sqrt(nb) || 1);
}

export function jaccard(a: string, b: string): number {
  const A = new Set(stems(a)), B = new Set(stems(b));
  if (!A.size || !B.size) return 0;
  let inter = 0;
  for (const x of A) if (B.has(x)) inter++;
  return inter / (A.size + B.size - inter);
}

// ── text helpers ──
export function escapeRe(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Regex that matches a term (and simple plural/possessive forms) at word boundaries. */
export function termRegex(term: string, flags = 'gi'): RegExp {
  const parts = term.trim().split(/\s+/).map(escapeRe);
  const last = parts.pop()!;
  const body = [...parts, `${last}(?:s|es|'s)?`].join('[\\s-]+');
  return new RegExp(`(?<![A-Za-z0-9])${body}(?![A-Za-z0-9])`, flags);
}

export function containsTerm(text: string, term: string): boolean {
  if (!term || term.length < 2) return false;
  return termRegex(term, 'i').test(text);
}

export function maskTerm(text: string, term: string, mask = '_____'): string {
  return text.replace(termRegex(term, 'gi'), mask);
}

export function capFirst(s: string) {
  return s ? s[0].toUpperCase() + s.slice(1) : s;
}
export function lowerFirst(s: string) {
  if (!s) return s;
  // keep acronyms / proper nouns
  if (/^[A-Z]{2,}/.test(s) || /^[A-Z][a-z]+\s[A-Z]/.test(s)) return s;
  return s[0].toLowerCase() + s.slice(1);
}
export function stripEndPunct(s: string) {
  return s.replace(/[\s.;:,]+$/, '').trim();
}
export function ensurePeriod(s: string) {
  const t = s.trim();
  return /[.!?]$/.test(t) ? t : t + '.';
}
export function wordCount(s: string) {
  return (s.match(/\S+/g) || []).length;
}
export function isTitleCase(s: string): boolean {
  const words = s.split(/\s+/).filter((w) => /^[A-Za-z]/.test(w));
  if (!words.length) return false;
  const minor = new Set(['and', 'or', 'of', 'the', 'in', 'on', 'for', 'to', 'a', 'an', 'with', 'vs', 'versus', 'as', 'at', 'by']);
  const caps = words.filter((w) => /^[A-Z]/.test(w) || minor.has(w.toLowerCase())).length;
  return caps / words.length >= 0.85 && /^[A-Z0-9]/.test(s);
}
export function isMostlyUpper(s: string): boolean {
  const letters = s.replace(/[^A-Za-z]/g, '');
  if (letters.length < 3) return false;
  const up = letters.replace(/[^A-Z]/g, '').length;
  return up / letters.length > 0.85;
}
export function titleCase(s: string): string {
  const minor = new Set(['and', 'or', 'of', 'the', 'in', 'on', 'for', 'to', 'a', 'an', 'with', 'as', 'at', 'by']);
  return s
    .toLowerCase()
    .split(/\s+/)
    .map((w, i) => (i > 0 && minor.has(w) ? w : w.charAt(0).toUpperCase() + w.slice(1)))
    .join(' ');
}

/** Article-safe joining: "a(n)" when the article would leak the answer. */
export function neutralizeArticles(stem: string): string {
  return stem.replace(/\b(a|an)\s+(_{3,})/gi, (_m, art: string, blank: string) => `${art[0] === 'A' ? 'A' : 'a'}(n) ${blank}`);
}

export function joinList(items: string[], conj = 'and'): string {
  if (items.length <= 1) return items.join('');
  if (items.length === 2) return `${items[0]} ${conj} ${items[1]}`;
  return `${items.slice(0, -1).join(', ')}, ${conj} ${items[items.length - 1]}`;
}

export function truncateWords(s: string, n: number): string {
  const w = s.split(/\s+/);
  return w.length <= n ? s : w.slice(0, n).join(' ') + '…';
}
