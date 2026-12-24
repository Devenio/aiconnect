// Where a regular expression may still read a growing text differently, as the answer guard reads an answer
// while it streams. A search from a position gives the same matches in any longer text, except from the first
// position whose attempt reached the end: there more text can complete a match, lengthen it or make it fail.
// That position is where the next check of the text must read again, and everything before it was read for
// good.
//
// `openSearch(re)` finds that position with a second expression built from `re`'s source, which matches from a
// position any text running to the end that a match of `re` from there could start with: for a sequence, its
// first element whole and the rest open, or its first element open; for a repetition, whole copies and then an
// open one; for a group, each of its alternatives open. An assertion that may read past the end, a lookahead,
// `\b`, `$`, is left out where it stands at the end, so more texts count as open, never fewer, and a lookahead's
// own text counts as read. A lookahead of one character is kept, since it reads no further than a character of
// the sequence does. A source this reading does not cover, such as one with a backreference, falls back to
// reading the whole text at every check.

const END = String.raw`(?![\s\S])`;
// Past this length, the built expression is not worth its cost and the whole text is read again instead.
const LONGEST_OPEN_SOURCE = 100_000;

type Node =
  // One character: a literal, an escape, a class or `.`.
  | { kind: 'character'; source: string }
  // `^`, `$`, `\b` or `\B`.
  | { kind: 'assertion'; source: string }
  // A group, read without its capture, or a group of modifiers such as `(?i:`.
  | { kind: 'group'; opening: string; body: Node[][] }
  | { kind: 'lookaround'; opening: string; ahead: boolean; body: Node[][] }
  | { kind: 'repetition'; node: Node; min: number; max: number };

class Unsupported extends Error {}

const QUANTIFIER = /^(?:([*+?])|\{(\d+)(?:(,)(\d*))?\})\??/;
const UNICODE_ESCAPE = /^\\(?:u\{[\dA-Fa-f]+\}|u[\dA-Fa-f]{4}|x[\dA-Fa-f]{2}|c[A-Za-z]|[pP]\{[^}]*\})/;
const LEGACY_ESCAPE = /^\\(?:u[\dA-Fa-f]{4}|x[\dA-Fa-f]{2}|c[A-Za-z])/;
const GROUP_OPENING = /^\((?:\?(?::|=|!|<=|<!|<[^>]+>|[a-z]*(?:-[a-z]+)?:))?/i;

// A regular expression's source read into the nodes above.
class SourceReader {
  private at = 0;
  private readonly source: string;
  private readonly unicode: boolean;
  // The `v` flag, whose classes nest.
  private readonly sets: boolean;

  constructor(source: string, unicode: boolean, sets: boolean) {
    this.source = source;
    this.unicode = unicode;
    this.sets = sets;
  }

  read(): Node[][] {
    const body = this.alternatives();
    if (this.at < this.source.length) {
      throw new Unsupported(this.source);
    }
    return body;
  }

  private alternatives(): Node[][] {
    const body = [this.sequence()];
    while (this.source[this.at] === '|') {
      this.at += 1;
      body.push(this.sequence());
    }
    return body;
  }

  private sequence(): Node[] {
    const nodes: Node[] = [];
    while (this.at < this.source.length && this.source[this.at] !== '|' && this.source[this.at] !== ')') {
      nodes.push(this.quantified(this.term()));
    }
    return nodes;
  }

  private quantified(node: Node): Node {
    const quantifier = QUANTIFIER.exec(this.source.slice(this.at, this.at + 32));
    if (!quantifier) {
      return node;
    }
    this.at += quantifier[0].length;
    const [, sign, min, comma, max] = quantifier;
    if (sign) {
      return { kind: 'repetition', node, min: sign === '+' ? 1 : 0, max: sign === '?' ? 1 : Infinity };
    }
    const upper = comma === undefined ? Number(min) : (max === '' ? Infinity : Number(max));
    return { kind: 'repetition', node, min: Number(min), max: upper };
  }

  private term(): Node {
    const character = this.source[this.at];
    if (character === '(') {
      return this.group();
    }
    if (character === '[') {
      return this.characterOf(this.classEnd());
    }
    if (character === '\\') {
      return this.escape();
    }
    if (character === '^' || character === '$') {
      this.at += 1;
      return { kind: 'assertion', source: character };
    }
    const length = this.unicode ? String.fromCodePoint(this.source.codePointAt(this.at) ?? 0).length : 1;
    return this.characterOf(this.at + length);
  }

  private characterOf(end: number): Node {
    const source = this.source.slice(this.at, end);
    this.at = end;
    return { kind: 'character', source };
  }

  private group(): Node {
    const opening = GROUP_OPENING.exec(this.source.slice(this.at))?.[0] ?? '(';
    this.at += opening.length;
    const body = this.alternatives();
    if (this.source[this.at] !== ')') {
      throw new Unsupported(this.source);
    }
    this.at += 1;
    if (/^\(\?<?[=!]/.test(opening)) {
      return { kind: 'lookaround', opening, ahead: !opening.startsWith('(?<'), body };
    }
    // A capture is read as a plain group, and a group of modifiers keeps them.
    const modifiers = /^\(\?[a-z]*(?:-[a-z]+)?:$/i.test(opening) && opening !== '(?:' ? opening : '(?:';
    return { kind: 'group', opening: modifiers, body };
  }

  // The index after the `]` closing the class that opens here. Only the `v` flag nests a class in another.
  private classEnd(): number {
    let depth = 0;
    for (let at = this.at; at < this.source.length; at += 1) {
      if (this.source[at] === '\\') {
        at += 1;
      } else if (this.source[at] === '[' && (this.sets || at === this.at)) {
        depth += 1;
      } else if (this.source[at] === ']' && --depth === 0) {
        return at + 1;
      }
    }
    throw new Unsupported(this.source);
  }

  private escape(): Node {
    const next = this.source[this.at + 1] ?? '';
    if (/[1-9k]/.test(next)) {
      throw new Unsupported(this.source);
    }
    if (next === 'b' || next === 'B') {
      this.at += 2;
      return { kind: 'assertion', source: `\\${next}` };
    }
    const rest = this.source.slice(this.at, this.at + 64);
    const known = (this.unicode ? UNICODE_ESCAPE : LEGACY_ESCAPE).exec(rest)?.[0];
    const single = `\\${String.fromCodePoint(this.source.codePointAt(this.at + 1) ?? 0)}`;
    return this.characterOf(this.at + (known ?? single).length);
  }
}

function whole(node: Node): string {
  switch (node.kind) {
    case 'character':
    case 'assertion':
      return node.source;
    case 'group':
    case 'lookaround':
      return `${node.opening}${node.body.map((sequence) => sequence.map(whole).join('')).join('|')})`;
    case 'repetition':
      return `(?:${whole(node.node)}){${node.min},${node.max === Infinity ? '' : node.max}}`;
  }
}

// The texts running to the end that the sequence's nodes from `from` on could start with. At the attempt's start,
// where `start` holds, the text that ends there is left to the one test of the end that `openSource` adds, so a
// position no match can start at costs a test of its first character and no test of the end.
function open(sequence: Node[], from = 0, start = false): string {
  const node = sequence[from];
  if (node === undefined) {
    return END;
  }
  // A group of one alternative reads as its nodes within the sequence, so they are not read twice, whole and open.
  if (node.kind === 'group' && node.opening === '(?:' && node.body.length === 1) {
    return open([...node.body[0], ...sequence.slice(from + 1)], 0, start);
  }
  const ended = start ? '' : `|${END}`;
  if (node.kind === 'lookaround') {
    // A lookaround reads no text, so the attempt is still at its start after one.
    const rest = open(sequence, from + 1, start);
    if (node.ahead && node.body.every(([only, ...more]) => more.length === 0 && only?.kind === 'character')) {
      // One character ahead is known unless the text ends there, as a character the sequence reads is.
      return `(?:${whole(node)}${rest}${ended})`;
    }
    return node.ahead ? `(?:${rest}|${openBody(node.body, start)})` : rest;
  }
  const rest = open(sequence, from + 1);
  switch (node.kind) {
    case 'character':
    case 'assertion':
      return `(?:${node.source}${rest}${ended})`;
    // Last in the sequence, a group or a repetition read whole is one of the texts its open reading takes.
    case 'group':
      return rest === END ? `${node.opening}${openBody(node.body, start)})`
        : `(?:${whole(node)}${rest}|${node.opening}${openBody(node.body, start)}))`;
    case 'repetition':
      return rest === END ? openRepetition(node) : `(?:${whole(node)}${rest}|${openRepetition(node)})`;
  }
}

function openBody(body: Node[][], start = false): string {
  return body.map((sequence) => open(sequence, 0, start)).join('|');
}

// Fewer whole copies than the most the repetition takes, then one open copy.
function openRepetition({ node, max }: Extract<Node, { kind: 'repetition' }>): string {
  if (max === 0) {
    return END;
  }
  return `(?:${whole(node)}){0,${max === Infinity ? '' : max - 1}}${open([node])}`;
}

export interface OpenSearch {
  // `re` with the flag that lets a search start at any position.
  readonly re: RegExp;
  // Matches from a position where the text is still open, or null when it cannot be told.
  readonly open: RegExp | null;
  readonly openAt: RegExp | null;
}

const searches = new WeakMap<RegExp, OpenSearch>();

function openSource(re: RegExp): string | null {
  try {
    const body = new SourceReader(re.source, /[uv]/.test(re.flags), re.flags.includes('v')).read();
    const source = `(?:${openBody(body, true)}|${END})`;
    return source.length <= LONGEST_OPEN_SOURCE ? source : null;
  } catch (error) {
    if (error instanceof Unsupported) {
      return null;
    }
    throw error;
  }
}

export function openSearch(re: RegExp): OpenSearch {
  const known = searches.get(re);
  if (known) {
    return known;
  }
  const flags = re.flags.replace(/[gyd]/g, '');
  const source = openSource(re);
  const search = {
    re: new RegExp(re.source, `${flags}g${re.flags.includes('d') ? 'd' : ''}`),
    open: source === null ? null : new RegExp(source, `${flags}g`),
    openAt: source === null ? null : new RegExp(source, `${flags}y`),
  };
  searches.set(re, search);
  return search;
}

// The first position from `from` where the text may still be read differently once it grows: `from` itself
// when the expression cannot tell, so the text keeps being read from there.
export function firstOpen(search: OpenSearch, text: string, from: number): number {
  if (!search.open) {
    return from;
  }
  search.open.lastIndex = from;
  return search.open.exec(text)?.index ?? text.length;
}

// Whether the attempt from `at` may still change once the text grows.
export function openAt(search: OpenSearch, text: string, at: number): boolean {
  if (!search.openAt) {
    return true;
  }
  search.openAt.lastIndex = at;
  return search.openAt.test(text);
}

export interface Matches {
  found: RegExpExecArray[];
  // Where the next search of the grown text starts: every match before it is the same in any longer text.
  resume: number;
}

// The matches of a global search of `text` from `from`, as `matchAll` gives them, and where the next search
// resumes. A match that starts before the first open position is final; one that runs past it moves the open
// position after it, since the search goes on from its end.
export function matchesFrom(search: OpenSearch, text: string, from: number): Matches {
  const found: RegExpExecArray[] = [];
  let resume = firstOpen(search, text, from);
  search.re.lastIndex = from;
  for (let match = search.re.exec(text); match; match = search.re.exec(text)) {
    found.push(match);
    if (match[0] === '') {
      search.re.lastIndex += 1;
    }
    if (match.index < resume && search.re.lastIndex > resume) {
      resume = firstOpen(search, text, search.re.lastIndex);
    }
  }
  return { found, resume };
}

// Whether `re` matches `text`, which matched nothing before `from`, and where the next test resumes.
export function testFrom(search: OpenSearch, text: string, from: number): { matched: boolean; resume: number } {
  search.re.lastIndex = from;
  const matched = search.re.test(text);
  return { matched, resume: matched ? from : firstOpen(search, text, from) };
}
