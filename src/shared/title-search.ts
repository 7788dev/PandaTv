// Studio and franchise names can be absent from the films' titles. General genre
// tags would crowd out exact title suggestions on short initials such as ST.
export const searchTopics: ReadonlySet<string> = new Set(['漫威', '迪士尼', '皮克斯', '吉卜力', '梦工厂', '高达', '柯南', '哆啦A梦']);

/** Shared title vocabulary. A match only supplies a query for real metadata, never a film. */
export interface InitialsDictionary {
  version: number;
  ranges: Array<[number, string]>;
  variants: { [code: string]: string };
  readings?: Record<string, string[]>;
}
interface TitleEntry { title: string; key: string; variants: string; displayTitle?: string; topic?: boolean }
export interface TitleMatch { score: number; offset: number; length: number }

/** Public suggestions are identity hints. Their generic "movie" type is not media metadata. */
export function suggestedSubjectIds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const ids = new Set<string>();
  for (const item of value) {
    if (!item || typeof item !== 'object' || item.type !== 'movie' || typeof item.url !== 'string') continue;
    try {
      const url = new URL(item.url);
      const id = /^\/subject\/(\d{1,16})\/?$/.exec(url.pathname)?.[1];
      if (id && (item.id === undefined || item.id === id) && url.protocol === 'https:' && url.hostname === 'movie.douban.com' && !url.username && !url.password) ids.add(id);
    } catch { /* Invalid identity hints do not become clickable results. */ }
    if (ids.size >= 8) break;
  }
  return [...ids];
}

export function initialQuery(value: string): string | undefined {
  const query = value.normalize('NFKC').toLowerCase().replace(/[\s'’]+/g, '').replace(/ü/g, 'v');
  return /^[a-z0-9]{2,100}$/.test(query) && /[a-z]/.test(query) ? query : undefined;
}

function normalizedTitle(title: string): string {
  return title.normalize('NFKC').replace(/[^\p{L}\p{N}]/gu, '');
}

export function titleCharacters(title: string): string[] {
  return Array.from(normalizedTitle(title));
}

function characterLetters(character: string, dictionary: InitialsDictionary): string {
  if (/^[a-z0-9]$/i.test(character)) return character.toLowerCase();
  const code = character.codePointAt(0)!;
  if (dictionary.variants[String(code)]) return dictionary.variants[String(code)];
  for (const [start, letters] of dictionary.ranges) {
    const offset = code - start;
    if (offset >= 0 && offset < letters.length) return letters[offset];
  }
  return '?';
}

function variantExpression(query: string): RegExp {
  // One position per letter; polyphonic readings do not create a Cartesian product.
  return new RegExp('(?:^|\\|)' + [...query].map(letter => `[^|]*${letter}[^|]*`).join('\\|') + '(?=\\||$)');
}

function initialsMatch(entry: TitleEntry, query: string, expression: RegExp): TitleMatch | undefined {
  let offset = entry.key.indexOf(query);
  let alternate = false;
  if (offset < 0 && entry.variants) {
    const found = expression.exec(entry.variants);
    if (found) {
      offset = (entry.variants.slice(0, found.index).match(/\|/g)?.length ?? 0) + (found[0].startsWith('|') ? 1 : 0);
      alternate = true;
    }
  }
  if (offset < 0) return;
  const exact = offset === 0 && entry.key.length === query.length;
  return { score: (exact ? 0 : offset === 0 ? 10 : 40 + offset) + (alternate ? 2 : 0) + (entry.key.length - query.length) / 1000, offset, length: query.length };
}

function readings(character: string, dictionary: InitialsDictionary): string[] {
  return dictionary.readings?.[character] ?? (/^[a-z0-9]$/i.test(character) ? [character.toLowerCase()] : []);
}

// Keep reachable positions in the input, never all permutations of a polyphonic title.
function pinyinMatch(title: string, query: string, dictionary: InitialsDictionary): TitleMatch | undefined {
  if (!dictionary.readings || query.length < 3) return;
  for (let start = 0; start < title.length - 1; start++) {
    let offsets: Set<number> | undefined;
    for (const word of readings(title[start], dictionary)) {
      if (word.length < query.length && query.startsWith(word)) (offsets ??= new Set()).add(word.length);
    }
    if (!offsets) continue;
    for (let i = start + 1; i < title.length && offsets.size; i++) {
      const next = new Set<number>();
      for (const word of readings(title[i], dictionary)) for (const at of offsets) {
        if (!query.startsWith(word, at)) continue;
        const end = at + word.length;
        if (end === query.length) {
          const length = i - start + 1;
          const base = start ? 35 + start : length === title.length ? -0.5 : 5;
          return { score: base + (title.length - length) / 1000, offset: start, length };
        }
        if (end < query.length) next.add(end);
      }
      offsets = next;
    }
  }
}

function entryMatch(entry: TitleEntry, query: string, expression: RegExp, dictionary: InitialsDictionary): TitleMatch | undefined {
  const initials = initialsMatch(entry, query, expression);
  const full = pinyinMatch(entry.title, query, dictionary);
  return full && (!initials || full.score < initials.score) ? full : initials;
}

/** Compile the literal, initials and variant matchers once for the entire search. */
function titleScorer(query: string, dictionary: InitialsDictionary) {
  const literal = normalizedTitle(query).toLowerCase();
  const initials = initialQuery(query);
  const expression = initials && variantExpression(initials);
  return (title: string): number => {
    const normalized = normalizedTitle(title);
    const plain = normalized.toLowerCase();
    const offset = literal ? plain.indexOf(literal) : -1;
    if (offset === 0 && plain === literal) return -2;
    if (!initials || !expression) return offset >= 0 ? -1 : Infinity;
    if (offset >= 0) return offset === 0 ? 3 : 4;
    const letters = Array.from(normalized, character => characterLetters(character, dictionary));
    const key = letters.map(group => group[0]).join('');
    const variants = letters.some(group => group.length > 1) ? letters.join('|') : '';
    return entryMatch({ title: plain, key, variants }, initials, expression, dictionary)?.score ?? Infinity;
  };
}

export function titleSearchScore(title: string, query: string, dictionary: InitialsDictionary): number {
  return titleScorer(query, dictionary)(title);
}

type RankedTerm = { term: string; score: number };

function rankTerm(found: RankedTerm[], term: string, score: number, limit: number) {
  if (found.length === limit && score >= found[limit - 1].score) return;
  if (!/[〇\u3400-\u9FFF\uF900-\uFAFF]/.test(term)) return;
  const previous = found.findIndex(row => row.term === term);
  if (previous >= 0) {
    if (found[previous].score <= score) return;
    found.splice(previous, 1);
  }
  // Preserve vocabulary order for ties, including at the cutoff.
  const insert = found.findIndex(row => row.score > score);
  found.splice(insert < 0 ? found.length : insert, 0, { term, score });
  if (found.length > limit) found.pop();
}

export class TitleSearchIndex {
  private readonly pairs = new Map<string, TitleEntry[]>();
  private count = 0;
  readonly generatedAt: string;
  get size() { return this.count; }

  constructor(readonly dictionary: InitialsDictionary, titles: string | readonly string[]) {
    if (dictionary.version !== 1 || !Array.isArray(dictionary.ranges) || !dictionary.variants) throw new Error('Invalid initials dictionary');
    const lines = typeof titles === 'string' ? titles.split(/\r\n?|\n/) : titles;
    if (lines[0] !== '# Panda title index v1') throw new Error('Invalid title vocabulary');
    this.generatedAt = lines[1]?.replace(/^# /, '') ?? '';
    for (const title of searchTopics) {
      const letters = titleCharacters(title).map(character => characterLetters(character, dictionary));
      this.index({ title, displayTitle: title, key: letters.map(group => group[0]).join(''), variants: letters.join('|'), topic: true });
    }
    for (let i = 2; i < lines.length; i++) this.addLine(lines[i]);
  }

  /** Give input, rendering and IPC turns during a cold load. Only publish the finished index. */
  static async load(dictionary: InitialsDictionary, titles: string, yieldControl: () => Promise<void>) {
    const lines = titles.split(/\r\n?|\n/);
    const index = new TitleSearchIndex(dictionary, lines.slice(0, 2));
    let deadline = performance.now() + 6;
    for (let i = 2; i < lines.length; i++) {
      index.addLine(lines[i]);
      if (i % 256 === 0 && performance.now() >= deadline) {
        await yieldControl();
        deadline = performance.now() + 6;
      }
    }
    return index;
  }

  private addLine(line: string) {
    const [key, variants, title] = line.split('\t');
    if (!title || !/^[a-z0-9]{2,160}$/.test(key)) return;
    // Most rows already consist entirely of NFKC-stable Han characters and ASCII.
    const plain = /^[\u3400-\u9FFF〇A-Za-z0-9]+$/.test(title) ? title : normalizedTitle(title);
    this.index({ title: plain, displayTitle: title, key, variants });
    this.count++;
  }

  private add(pair: string, entry: TitleEntry) {
    const bucket = this.pairs.get(pair);
    if (!bucket) this.pairs.set(pair, [entry]);
    else if (bucket[bucket.length - 1] !== entry) bucket.push(entry);
  }

  private index(entry: TitleEntry) {
    const { key, variants, title } = entry;
    const letters = variants ? variants.split('|') : undefined;
    const lower = title.toLowerCase();
    // Adjacent initials and syllable starts cover internal fragments as well as prefixes.
    for (let i = 0; i < key.length - 1; i++) {
      this.add(key.slice(i, i + 2), entry);
      if (letters && (letters[i] !== key[i] || letters[i + 1] !== key[i + 1])) {
        for (const a of letters[i]) for (const b of letters[i + 1]) this.add(a + b, entry);
      }
      for (const word of readings(lower[i], this.dictionary)) {
        if (word.length > 1) this.add(word.slice(0, 2), entry);
        else for (const next of readings(lower[i + 1], this.dictionary)) this.add(word + next[0], entry);
      }
    }
  }

  hints(input: string, limit = 8): string[] {
    return this.terms(input, limit);
  }

  terms(input: string, limit = 6): string[] {
    return this.findTerms(input, limit, 'fragment');
  }

  completeTerms(input: string, limit = 6): string[] {
    return this.findTerms(input, limit, 'complete');
  }

  expand(input: string, limit = 6): string[] {
    return this.findTerms(input, limit, 'both');
  }

  private findTerms(input: string, limit: number, mode: 'fragment' | 'complete' | 'both'): string[] {
    const query = initialQuery(input);
    if (!query || limit <= 0) return [];
    const expression = variantExpression(query);
    const fragments: RankedTerm[] = [], complete: RankedTerm[] = [];
    for (const entry of this.pairs.get(query.slice(0, 2)) ?? []) {
      const match = entryMatch(entry, query, expression, this.dictionary);
      if (!match || (entry.topic && match.length !== entry.title.length)) continue;
      // Fragments and complete titles have independent top-k limits and duplicate rules.
      if (mode !== 'complete') rankTerm(fragments, entry.title.slice(match.offset, match.offset + match.length), match.score, limit);
      if (mode !== 'fragment') rankTerm(complete, entry.displayTitle ?? entry.title, match.score, limit);
    }
    return [...new Set([...fragments, ...complete].map(row => row.term))];
  }

  score(title: string, query: string) { return titleSearchScore(title, query, this.dictionary); }

  scorer(query: string) {
    const score = titleScorer(query, this.dictionary);
    // Only retain title strings for this query, not across catalogue refreshes.
    const scores = new Map<string, number>();
    return (titles: readonly (string | undefined)[]) => {
      let best = Infinity;
      for (const title of titles) {
        if (!title) continue;
        let value = scores.get(title);
        if (value === undefined) {
          value = score(title);
          scores.set(title, value);
        }
        best = Math.min(best, value);
      }
      return best;
    };
  }

  scoreTitles(titles: readonly (string | undefined)[], query: string) {
    return this.scorer(query)(titles);
  }
}
