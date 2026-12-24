// The inline runs of one line of the answer: plain text, bold, italic, code and links, each read where its mark
// starts. Models write light Markdown even when asked for plain text, so the module shows it as formatting. A mark
// the stream has not closed yet stays plain text until its closing half arrives. An image is never drawn, since it
// would load by itself: its description stays as text. A bare web address becomes a link labelled with its host
// and path, its letters decoded and drawn left to right, and a link inside bold or italic text stays a link. A
// link's words show their bold, italic and code, and a link or an address inside them stays text. An address in
// angle brackets is a link without its brackets, and a `<br>` breaks the line. A backslash before punctuation shows
// the punctuation alone, and one that ends a line is a line break once the next line joins its paragraph or list
// item (joinLine). The blocks these runs make up are read in answerMarkdown.ts.

import { leadsToSitePage } from '@tensorpass/aiconnect';

// A text run marked `isolated` is drawn apart from the text around it, in the direction of its first letter: a path
// segment of an address in another script. A link marked `address` is labelled with its own address and is drawn
// left to right whatever the direction of the answer around it.
export type InlineRun =
  | { kind: 'text'; text: string; isolated?: true }
  | { kind: 'strong'; runs: InlineRun[] }
  | { kind: 'em'; runs: InlineRun[] }
  | { kind: 'code'; text: string }
  | { kind: 'link'; runs: InlineRun[]; href: string; address?: true };

// A bare address ends before a space, a closing bracket, a quote or an asterisk, and never on the
// punctuation that closes a sentence: the same address the answer guard reads (WEB_ADDRESS in core). Its
// parentheses come in pairs, as in Wikipedia's `/wiki/Mercury_(planet)`, so a closing parenthesis with no
// opening one ends it. The address is read in pieces that each end on a letter or a pair, so the pair is
// tried as the address's end before its opening parenthesis is.
const ADDRESS_PAIR = String.raw`\([^\s()\]>"'\x60*]*\)`;
const BARE_ADDRESS = String.raw`(?:[^\s()\]>"'\x60*]*(?:${ADDRESS_PAIR}|[^\s)\]>"'\x60*.,;:!?]))+`;
// A link's destination is read as the answer guard reads it (MARKDOWN_DESTINATION in core's answerGuard.ts), so
// the module draws no address the guard did not check: no space and no `>`, its parentheses in pairs, an
// unpaired opening one kept and an unpaired closing one ending it. `(?=(…))\k<…>` takes the guard's whole
// destination and stops the regex from trying a shorter one: when a title followed the address, the shorter
// `Mercury_(planet` was taken, with the pair's closing parenthesis read as the link's end. In angle brackets,
// as CommonMark allows, the brackets are not part of the destination, and a destination without them never
// starts with `<`. A CommonMark title in double quotes, single quotes or parentheses may follow it after a
// space and is not shown. An image reads the same spellings, so an image with a title stays its description.
// The destination ends before a `](`, where the guard reads on and stops any answer whose destination holds
// one, so the module draws a link only where the two readings are the same. Read past it, each `[x](` of a
// run such as `[x](y[x](y…` read the destination to the run's end, 98 ms for a line of 16,000 characters.
const LINK_DESTINATION = String.raw`(?:[^()\s>\]]|\](?!\()|\([^()\s>]*\)|\()+`;
const LINK_TITLE = String.raw`(?:\s+(?:"[^"]*"|'[^']*'|\([^()]*\)))?`;
const ANGLED_HREF = String.raw`<(?=(?<angled>${LINK_DESTINATION})>)\k<angled>>`;
const BARE_HREF = String.raw`(?!<)(?=(?<bare>${LINK_DESTINATION}))\k<bare>`;
const IMAGE_SOURCE = String.raw`(?:<${LINK_DESTINATION}>|(?!<)${LINK_DESTINATION})`;
const linkTail = (destination: string) => String.raw`\]\(\s*${destination}${LINK_TITLE}\s*\)`;
// The marks of a line, each read where it starts: an escape, bold, code, an image, a link, a bare address and
// italic, in that order where two may start at one position, as one alternation of them would read the line.
//
// Bold words may hold italic ones and italic words bold ones, as in `**I'd pick *Piranesi* tonight**`, so each
// reads past whole pairs of the other's marks, and past an asterisk with a space on both sides, as in `2 * 3`. An
// italic's closing asterisk follows no space, as in CommonMark, and is not the first of bold words' marks. A run
// of text holds no asterisk, so a line that closes none of its marks is still read once from each. A run of text
// holds a backslash escape whole, so an escaped asterisk neither opens nor closes bold or italic words.
const PLAIN = String.raw`(?:\\.|[^*\\\n])`;
const SPACED_ASTERISK = String.raw`(?<=\s)\*(?=\s)`;
const EM_PAIR = String.raw`\*(?:\\.|[^*\s\\])${PLAIN}*(?<!\s)\*`;
const STRONG_PAIR = String.raw`\*\*${PLAIN}+\*\*`;
const STRONG_WORDS = String.raw`(?!\*\*)${PLAIN}*(?:(?:${EM_PAIR}|${SPACED_ASTERISK})${PLAIN}*)*`;
const EM_WORDS = String.raw`(?=\\.|[^*\s\\]|${STRONG_PAIR})${PLAIN}*`
  + String.raw`(?:(?:${STRONG_PAIR}|${SPACED_ASTERISK})${PLAIN}*)*(?<!\s)`;
const STRONG = new RegExp(String.raw`\*\*(${STRONG_WORDS})\*\*`, 'y');
const IMAGE_TAIL = new RegExp(linkTail(IMAGE_SOURCE), 'y');
const LINK_TAIL = new RegExp(linkTail(`(?:${ANGLED_HREF}|${BARE_HREF})`), 'y');
const ADDRESS = new RegExp(String.raw`\b((?:https?:\/\/|www\.)${BARE_ADDRESS})`, 'iy');
const EM = new RegExp(String.raw`\*(${EM_WORDS})\*(?!\*${PLAIN}+\*\*)`, 'y');
const LABEL_END = /[\]\n]/g;
const BACKTICK = 0x60;
// The characters a mark starts on, by their code: the reading looks each character of a line up here, which a
// set of one character strings made slower, most of all for the letters outside ASCII.
const MARK_STARTS = new Uint8Array(128);
for (const mark of '\\*\x60![hHwW<') {
  MARK_STARTS[mark.charCodeAt(0)] = 1;
}
const WEB_OR_MAIL = /^(https?:\/\/|mailto:)/i;
const SCHEME = /^https?:\/\//i;
const LABEL_LENGTH = 40;
// What stands for the segments or the characters a shortened address label leaves out.
const ELIDED = '…';
const lengthOf = (text: string): number => [...text].length;
const LINE_BREAK_RUN: InlineRun = { kind: 'text', text: '\n' };

// Whether `href` stays on the page's own site, read as the conversation's guards read it.
export function onSite(href: string): boolean {
  return leadsToSitePage(href, globalThis.location?.origin);
}

// Links open only to the web, to mail, or to a page of the site itself.
function opensSafely(href: string): boolean {
  return WEB_OR_MAIL.test(href) || onSite(href);
}

// A run of percent escapes in an address's path, decoded as a whole since one letter takes up to four bytes.
const ESCAPES = /(?:%[\da-f]{2})+/gi;
// The characters a label shows decoded: letters and numbers of any script, and every combining mark that follows
// one, since the shin of שַּׁבָּת carries three. The answer's own text draws any stack of marks the model writes, so a
// cap on them would protect nothing. A space, a symbol such as U+2215 DIVISION SLASH, a control such as U+202E and
// a mark after a slash keep their escapes.
const READABLE = /^[\p{L}\p{N}]$/u;
const MARK = /^\p{M}$/u;
// Letters that draw nothing, such as U+3164 HANGUL FILLER, keep their escapes too, so no invisible letter hides in
// a label.
const IGNORABLE = /^\p{Default_Ignorable_Code_Point}$/u;
// Inside the link's left to right direction a label of printable ASCII draws in the order it is written, so only a
// label with another character has segments drawn apart.
const ASCII = /^[\x20-\x7e]*$/;
const SEGMENT = /[^/]+/g;
const UTF8 = new TextEncoder();

// A run of escapes with each character the label may show decoded, and the escapes of every other character kept
// as the address writes them. `previous` is the path's character before the run, so a mark escaped after a plain
// `e` shows on it. Escapes that do not decode as UTF-8 stay as they are.
function decodedEscapes(escapes: string, previous: string): string {
  let characters: string[];
  try {
    characters = [...decodeURIComponent(escapes)];
  } catch {
    return escapes;
  }
  let afterShown = READABLE.test(previous);
  let at = 0;
  return characters.map((character) => {
    const shown = !IGNORABLE.test(character) && (MARK.test(character) ? afterShown : READABLE.test(character));
    const written = escapes.slice(at, at + 3 * UTF8.encode(character).length);
    at += written.length;
    afterShown = shown;
    return shown ? character : written;
  }).join('');
}

// An address's path as the URL parser writes it, every character outside ASCII as escapes, with the letters and
// numbers decoded for the label.
function readablePath(path: string): string {
  return path.replace(ESCAPES, (escapes, at: number) => decodedEscapes(escapes, at > 0 ? path[at - 1] : ''));
}

// The runs of a label that holds a character outside ASCII: each segment holding one is drawn apart, since the
// link's single direction would draw `shop.example/عروض/2024/12` with its numbers before the Arabic word. The … of a
// shortened label draws in the link's direction with the slashes around it.
function segmentRuns(label: string): InlineRun[] {
  const runs: InlineRun[] = [];
  let cursor = 0;
  for (const { 0: segment, index } of label.matchAll(SEGMENT)) {
    if (!ASCII.test(segment) && segment !== ELIDED) {
      if (index > cursor) {
        runs.push({ kind: 'text', text: label.slice(cursor, index) });
      }
      runs.push({ kind: 'text', text: segment, isolated: true });
      cursor = index + segment.length;
    }
  }
  return cursor < label.length ? [...runs, { kind: 'text', text: label.slice(cursor) }] : runs;
}

// A label longer than LABEL_LENGTH characters keeps its host and its last segment, which names the page, and the
// segments after the host that fit, with … in place of the others: `tensorpass.app/docs/modules/web-components`
// reads `tensorpass.app/docs/…/web-components`. Cutting at the limit wrote `tensorpass.app/docs/modules/web-compone…`,
// with the sentence's full stop after it. A label whose host and last segment alone pass the limit is cut at its
// end, between whole characters.
function shortened(host: string, path: string): string {
  const whole = `${host}${path}`;
  if (lengthOf(whole) <= LABEL_LENGTH) {
    return whole;
  }
  const segments = path.split('/').filter(Boolean);
  const end = `/${ELIDED}/${segments.at(-1)}`;
  if (segments.length > 1 && lengthOf(`${host}${end}`) <= LABEL_LENGTH) {
    let kept = host;
    for (const segment of segments.slice(0, -1)) {
      if (lengthOf(`${kept}/${segment}${end}`) > LABEL_LENGTH) {
        break;
      }
      kept = `${kept}/${segment}`;
    }
    return `${kept}${end}`;
  }
  return `${[...whole].slice(0, LABEL_LENGTH - 1).join('')}${ELIDED}`;
}

// A bare address as a reader scans it: the host without www, as the URL parser writes it, and the path with its
// letters decoded, shortened past LABEL_LENGTH characters.
function addressLabel(href: string): InlineRun[] {
  const url = new URL(href);
  const host = url.host.replace(/^www\./i, '');
  const path = readablePath(url.pathname).replace(/\/$/, '');
  const label = shortened(host, path);
  return ASCII.test(`${host}${path}`) ? [{ kind: 'text', text: label }] : segmentRuns(label);
}

// A CommonMark autolink to the web or to mail, as in `<https://example.com/menu>`: its whole address is the one the
// answer guard reads between the brackets (AUTOLINK in core's markdownAddresses.ts), and the brackets are not
// shown. An autolink to any other scheme stays as it is written, and so does `<mailto:>`, which has no address
// to show and would draw an empty link.
const AUTOLINK = /<((?:https?|mailto):[^\s<>]+)>/iy;
// A `<br>` breaks the line where it stands, as GitHub draws it, and is the one HTML tag read: a table's row is one
// line of Markdown, so models write it where a cell holds two lines, as in `1 user<br>5 GB`. It is a mark of the
// line, read where it starts, so the code spans and escapes before it are read first, bold words and a link's
// words hold it, and a line of any length is read once. Any other tag stays text.
const LINE_BREAK = /<br\s*\/?>/iy;

// Whether `address` parses as a URL. `URL.canParse` does this in one call, but Safari gained it only in 17.0
// and Chromium in 120, and a visitor on an older browser still has to read the answer, so the constructor is
// asked instead and its refusal read as no, as the core's address reader asks it for `URL.parse`.
function parses(address: string): boolean {
  try {
    return Boolean(new URL(address));
  } catch {
    return false;
  }
}

function autolinkRun(address: string): InlineRun | null {
  if (!parses(address)) {
    return null;
  }
  if (SCHEME.test(address)) {
    return { kind: 'link', runs: addressLabel(address), href: address, address: true };
  }
  const label: InlineRun = { kind: 'text', text: address.replace(/^mailto:/i, '') };
  return { kind: 'link', runs: [label], href: address, address: true };
}

function addressRun(address: string): InlineRun {
  const href = SCHEME.test(address) ? address : `https://${address}`;
  return parses(href)
    ? { kind: 'link', runs: addressLabel(href), href, address: true }
    : { kind: 'text', text: address };
}

// A line as it is read: the end of the label read last, and the tail of a link or an image read at each `]`.
// Every `[` before one `]` has its label end there and shares its tail, so the line reads each once. Read from
// each `[`, a run of `[` read to the same `]` from each, 121 ms for a line of 16,000. `inLink` marks a link's
// words, where a link or a bare address stays as written, since a link holds no link.
interface LineReading {
  text: string;
  inLink: boolean;
  labelEnd: number;
  linkTails: Map<number, RegExpExecArray | null>;
  imageTails: Map<number, RegExpExecArray | null>;
  code?: CodeSearch;
  boldReading?: string;
}

// What the code spans of a line learnt of its backtick runs, so each stretch of the line is searched once. A span
// closes on its first run of the same length, so a search that finds it ends where the span ends and the line
// is read on from there. A search keeps the start of the last run of each length it passed, and one that finds
// nothing has passed every run up to the line break: after it, a run closes nothing when no run of its length
// starts after it, and `searchedTo` marks that line break. `literalUntil` ends the run that closed nothing, whose
// backticks all stay text, so its next backtick opens nothing.
interface CodeSearch {
  lineEnd: number;
  searchedTo: number;
  lastRuns: Map<number, number>;
  literalUntil: number;
}

interface Mark {
  end: number;
  run: InlineRun;
}

function matchAt(pattern: RegExp, text: string, at: number): RegExpExecArray | null {
  pattern.lastIndex = at;
  return pattern.exec(text);
}

// The first `]` or line break at or after `from`, which ends a label that starts before it. A line asks with
// growing positions, so each stretch is searched once.
function labelEnd(reading: LineReading, from: number): number {
  if (from > reading.labelEnd) {
    reading.labelEnd = matchAt(LABEL_END, reading.text, from)?.index ?? reading.text.length;
  }
  return reading.labelEnd;
}

function tailAt(reading: LineReading, kind: 'link' | 'image', at: number): RegExpExecArray | null {
  const tails = kind === 'link' ? reading.linkTails : reading.imageTails;
  if (!tails.has(at)) {
    tails.set(at, matchAt(kind === 'link' ? LINK_TAIL : IMAGE_TAIL, reading.text, at));
  }
  return tails.get(at) ?? null;
}

// A link from the `[` at `at`. One the guards would not open stays as its whole text.
function linkAt(reading: LineReading, at: number): Mark | null {
  const close = labelEnd(reading, at + 1);
  const tail = close > at + 1 ? tailAt(reading, 'link', close) : null;
  if (!tail) {
    return null;
  }
  const end = close + tail[0].length;
  const href = tail.groups?.angled ?? tail.groups?.bare ?? '';
  const text = reading.text.slice(at + 1, close);
  const run: InlineRun = opensSafely(href)
    ? { kind: 'link', runs: readRuns(text, true), href }
    : { kind: 'text', text: reading.text.slice(at, end) };
  return { end, run };
}

// An image from the `!` at `at`, which stays its description.
function imageAt(reading: LineReading, at: number): Mark | null {
  if (reading.text[at + 1] !== '[') {
    return null;
  }
  const close = labelEnd(reading, at + 2);
  const tail = tailAt(reading, 'image', close);
  return tail ? { end: close + tail[0].length, run: { kind: 'text', text: reading.text.slice(at + 2, close) } } : null;
}

// Whether a mark may start on the character at `at`.
function startsMark(text: string, at: number): boolean {
  const code = text.charCodeAt(at);
  return code < MARK_STARTS.length && MARK_STARTS[code] === 1;
}

// A backslash before ASCII punctuation, which CommonMark reads as that character alone: an escaped asterisk
// opens no italics, and an escaped underscore, hash or dollar sign shows without its backslash. A code span
// keeps its backslashes, since its text is never read for marks. The character is checked by its code, as a
// line of escaped backticks holds one escape every few characters.
function escapedAt(text: string, at: number): Mark | null {
  const code = text.charCodeAt(at + 1);
  const punctuation = (code >= 0x21 && code <= 0x2f) || (code >= 0x3a && code <= 0x40) || (code >= 0x5b && code <= 0x60)
    || (code >= 0x7b && code <= 0x7e);
  return punctuation ? { end: at + 2, run: { kind: 'text', text: text[at + 1] } } : null;
}

// The end of the run of backticks at `at`.
function runEnd(text: string, at: number): number {
  let end = at;
  while (text.charCodeAt(end) === BACKTICK) {
    end += 1;
  }
  return end;
}

// The start of the first run of `length` backticks from `from` before the line break, or -1. Past the line break a
// failed search reached, the runs are searched and kept again. Before it, a length whose last run starts before
// `from` is answered without a search, and any other finds its run.
function closingRun(text: string, search: CodeSearch, from: number, length: number): number {
  const searched = from < search.searchedTo;
  if (searched && (search.lastRuns.get(length) ?? -1) < from) {
    return -1;
  }
  if (search.lineEnd < from) {
    const lineBreak = text.indexOf('\n', from);
    search.lineEnd = lineBreak === -1 ? text.length : lineBreak;
  }
  // The line is read a character at a time, `start` holding where the run being read began.
  let start = -1;
  for (let at = from; at <= search.lineEnd; at += 1) {
    if (at < search.lineEnd && text.charCodeAt(at) === BACKTICK) {
      start = start === -1 ? at : start;
    } else if (start !== -1) {
      if (at - start === length) {
        return start;
      }
      if (!searched) {
        search.lastRuns.set(at - start, start);
      }
      start = -1;
    }
  }
  search.searchedTo = search.lineEnd;
  return -1;
}

// A code span from the run of backticks at `at`, which closes on the next run of the same length, as in CommonMark,
// so a span of two holds a single backtick, as in `` git log --format=`%h` ``. A run that closes nothing stays text.
// A backslash escapes no backtick inside a span, so a closing run is every backtick in a row, while a backtick a
// backslash escapes before the opening run is not part of it.
function codeAt(reading: LineReading, at: number): Mark | null {
  const { text } = reading;
  reading.code ??= { lineEnd: -1, searchedTo: -1, lastRuns: new Map(), literalUntil: 0 };
  const search = reading.code;
  if (at < search.literalUntil) {
    return null;
  }
  const end = runEnd(text, at);
  const close = closingRun(text, search, end, end - at);
  if (close === -1) {
    search.literalUntil = end;
    return null;
  }
  return { end: close + end - at, run: { kind: 'code', text: codeText(text.slice(end, close)) } };
}

// The text of a code span without one space at each end when it has both and is not only spaces, as CommonMark
// reads it, since a model writes `` `a` `` with spaces so the inner backticks do not touch the span's own.
function codeText(code: string): string {
  return code.startsWith(' ') && code.endsWith(' ') && /[^ ]/.test(code) ? code.slice(1, -1) : code;
}

// The line as bold and italic words are read: each asterisk and backslash inside a closed code span becomes a
// letter, since a code span is read before them, as in CommonMark. An asterisk in `*.ts` or `SELECT *` then
// neither closes the bold words around the span nor opens italic ones. The spans are the ones `codeAt` reads:
// a run of backticks that no backslash escapes, closed by the next run of the same length on the line. Each
// length's runs are searched once, from where the last search of that length stopped, so a line is read once.
function boldReading(reading: LineReading): string {
  if (reading.boldReading !== undefined) {
    return reading.boldReading;
  }
  const { text } = reading;
  if (!text.includes('\x60')) {
    reading.boldReading = text;
    return text;
  }
  const runs = new Map<number, number[]>();
  for (let at = 0; at < text.length;) {
    const end = runEnd(text, at);
    if (end > at) {
      const starts = runs.get(end - at) ?? [];
      starts.push(at);
      runs.set(end - at, starts);
      at = end;
    } else {
      at += 1;
    }
  }
  const searched = new Map<number, number>();
  const chars = text.split('');
  let lineEnd = -1;
  for (let at = 0; at < text.length;) {
    if (text[at] === '\\') {
      at += 2;
      continue;
    }
    const end = runEnd(text, at);
    if (end === at) {
      at += 1;
      continue;
    }
    const starts = runs.get(end - at) ?? [];
    let next = searched.get(end - at) ?? 0;
    while (next < starts.length && starts[next] < end) {
      next += 1;
    }
    searched.set(end - at, next);
    const close = starts[next];
    if (lineEnd < end) {
      const lineBreak = text.indexOf('\n', end);
      lineEnd = lineBreak === -1 ? text.length : lineBreak;
    }
    if (close === undefined || close > lineEnd) {
      at = end;
      continue;
    }
    for (let inside = end; inside < close; inside += 1) {
      if (chars[inside] === '*' || chars[inside] === '\\') {
        chars[inside] = 'x';
      }
    }
    at = close + end - at;
  }
  reading.boldReading = chars.join('');
  return reading.boldReading;
}

// Bold, code or italic from the `*` or backtick at `at`. Bold and italic words are read with the line's
// `inLink`, so bold words inside a link's words hold no link either. Where they end is read on `boldReading`,
// and their words are taken from the line itself.
function delimitedAt(reading: LineReading, at: number): Mark | null {
  const { text, inLink } = reading;
  if (text[at] === '\x60') {
    return codeAt(reading, at);
  }
  const words = boldReading(reading);
  const strong = matchAt(STRONG, words, at);
  if (strong) {
    const end = at + strong[0].length;
    return { end, run: { kind: 'strong', runs: readRuns(text.slice(at + 2, end - 2), inLink) } };
  }
  const em = matchAt(EM, words, at);
  return em
    ? { end: at + em[0].length, run: { kind: 'em', runs: readRuns(text.slice(at + 1, at + 1 + em[1].length), inLink) } }
    : null;
}

// A line break or an autolink from the `<` at `at`. A link's words hold a line break and no autolink.
function angledAt({ text, inLink }: LineReading, at: number): Mark | null {
  if (matchAt(LINE_BREAK, text, at)) {
    return { end: LINE_BREAK.lastIndex, run: { kind: 'text', text: '\n' } };
  }
  const autolink = inLink ? null : matchAt(AUTOLINK, text, at);
  const run = autolink ? autolinkRun(autolink[1]) : null;
  return autolink && run ? { end: at + autolink[0].length, run } : null;
}

function markAt(reading: LineReading, at: number): Mark | null {
  const { text, inLink } = reading;
  if (text[at] === '\\') {
    return escapedAt(text, at);
  }
  if (text[at] === '!') {
    return imageAt(reading, at);
  }
  if (text[at] === '[') {
    return inLink ? null : linkAt(reading, at);
  }
  if (text[at] === '*' || text[at] === '\x60') {
    return delimitedAt(reading, at);
  }
  if (text[at] === '<') {
    return angledAt(reading, at);
  }
  if (inLink) {
    return null;
  }
  const address = matchAt(ADDRESS, text, at);
  return address ? { end: at + address[0].length, run: addressRun(address[1]) } : null;
}

function readRuns(text: string, inLink: boolean): InlineRun[] {
  const reading: LineReading = { text, inLink, labelEnd: -1, linkTails: new Map(), imageTails: new Map() };
  const runs: InlineRun[] = [];
  let cursor = 0;
  for (let at = 0; at < text.length; at += 1) {
    const mark = startsMark(text, at) ? markAt(reading, at) : null;
    if (!mark) {
      continue;
    }
    if (at > cursor) {
      runs.push({ kind: 'text', text: text.slice(cursor, at) });
    }
    runs.push(mark.run);
    cursor = mark.end;
    at = mark.end - 1;
  }
  if (cursor < text.length) {
    runs.push({ kind: 'text', text: text.slice(cursor) });
  }
  return runs;
}

// The runs of one line of the answer.
export function inlineRuns(text: string): InlineRun[] {
  return readRuns(text, false);
}

// Whether `line` ends in a backslash that no backslash before it escapes.
function endsInBackslash(line: string): boolean {
  let run = 0;
  while (line[line.length - 1 - run] === '\\') {
    run += 1;
  }
  return run % 2 === 1;
}

/**
 * Adds `line` after a line break to the runs of the paragraph or the list item that `above`, the line right above
 * it, ends. A backslash that ends `above`, which no backslash before it escapes, is a hard line break in CommonMark:
 * the break is drawn where it stands, so the backslash leaves the runs, and the spaces that start `line` are not
 * drawn either. No mark of a line ends on that backslash, so it is the last character of the runs' last text. A
 * bare address that takes it as its last character keeps it, as before.
 */
export function joinLine(runs: InlineRun[], above: string, line: string): void {
  const last = runs.at(-1);
  if (!endsInBackslash(above) || last?.kind !== 'text' || !last.text.endsWith('\\')) {
    runs.push(LINE_BREAK_RUN, ...inlineRuns(line));
    return;
  }
  runs.pop();
  if (last.text.length > 1) {
    runs.push({ kind: 'text', text: last.text.slice(0, -1) });
  }
  runs.push(LINE_BREAK_RUN, ...inlineRuns(line.replace(/^[ \t]+/, '')));
}
