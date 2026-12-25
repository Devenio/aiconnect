// The site's search index: pages cut into passages under their headings, a BM25 ranking over them, and a
// page read back in parts. Pure functions with no dependency. The index is plain JSON, built once from the
// site's pages and read by the MCP server, so a search costs the site no model and no service.

/**
 * @typedef {{ url: string, title: string, text: string }} Page
 * @typedef {{ url: string, title: string, heading: string, text: string }} Passage
 * @typedef {Passage & { headings?: string[], length: number, terms: Record<string, number> }} IndexedPassage
 * @typedef {{ builtAt: string, pages: number, averageLength: number,
 *   documentFrequency: Record<string, number>, passages: IndexedPassage[] }} SiteIndex
 */

const PASSAGE_CHARS = 1200;
const K1 = 1.2;
const B = 0.75;
const TITLE_WEIGHT = 2;

const STOP_WORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'do', 'for', 'from', 'how', 'i', 'in', 'is', 'it', 'of', 'on',
  'or', 'the', 'to', 'what', 'with', 'you', 'your', 'au', 'aux', 'ce', 'de', 'des', 'du', 'en', 'est', 'et', 'il',
  'la', 'le', 'les', 'un', 'une', 'pour', 'que', 'qui', 'sur', 'dans', 'par', 'pas', 'vous', 'nous', 'je',
  'את', 'של', 'על', 'עם', 'זה', 'מה', 'איך', 'יש', 'לא', 'גם', 'או',
]);
const HEBREW_PREFIXES = /^[והבלמשכ](?=[֐-׿]{3,})/u;

// Words as the index stores them: lower case, accents removed, an English plural reduced to its singular,
// and in Hebrew the word with and without its one letter prefix (ה, ו, ב, ל, מ, ש, כ).
// The Turkish "ı" is a letter without an accent to remove, and its capital "I" becomes "i", so it is stored as "i".
/** @param {string} text @returns {string[]} */
export function tokenize(text) {
  const plain = String(text).normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replaceAll('ı', 'i');
  const words = plain.match(/[\p{L}\p{N}]+/gu) ?? [];
  return words.flatMap((word) => {
    if (STOP_WORDS.has(word) || word.length < 2) {
      return [];
    }
    if (HEBREW_PREFIXES.test(word)) {
      return [word, word.replace(HEBREW_PREFIXES, '')];
    }
    return singularForms(word);
  });
}

// A plural beside its singular: dropping a final "s" joins "prices" and "price", but leaves "policies" as
// "policie" and "classes" as "classe", which miss "policy" and "class". An "-ies" plural comes from "-y"
// (policies) or from "-ie" (movies), and an "-es" plural from a word ending in s, x, z, ch, sh or o
// (classes, boxes, watches, heroes) or in "e" (caches, cases, sizes, shoes). Both readings are kept, so
// either spelling finds the other. A word ending in "ss" (class, access) is no plural and stays as it is.
/** @param {string} word @returns {string[]} */
function singularForms(word) {
  if (word.length <= 4 || !word.endsWith('s') || word.endsWith('ss')) {
    return [word];
  }
  const withoutS = word.slice(0, -1);
  if (word.endsWith('ies')) {
    return [withoutS, `${word.slice(0, -3)}y`];
  }
  if (/(?:s|x|z|ch|sh|o)es$/.test(word)) {
    return [withoutS, word.slice(0, -2)];
  }
  return [withoutS];
}

// A sentence end: its mark, a closing quote or bracket, then a space. Chinese and Japanese marks need no space.
const SENTENCE_END = /[.!?…]["'”’)\]]*\s+|[。！？]/gu;

// Where to cut a text longer than PASSAGE_CHARS: after the last sentence that ends within the limit, else at
// the last space, else at the limit, without splitting a character written as a surrogate pair.
function cutPoint(text) {
  const head = text.slice(0, PASSAGE_CHARS);
  const sentenceEnd = [...head.matchAll(SENTENCE_END)].at(-1);
  if (sentenceEnd) {
    return sentenceEnd.index + sentenceEnd[0].length;
  }
  const space = head.search(/\s\S*$/u);
  if (space > 0) {
    return space;
  }
  return /[\uD800-\uDBFF]$/.test(head) ? PASSAGE_CHARS - 1 : PASSAGE_CHARS;
}

// A paragraph in pieces of PASSAGE_CHARS at most. A search returns a passage whole, so a paragraph longer
// than one passage is cut here, where the cut can fall at a sentence end.
function piecesOf(block) {
  const pieces = [];
  let rest = block.trim();
  while (rest.length > PASSAGE_CHARS) {
    const cut = cutPoint(rest);
    pieces.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  return [...pieces, rest];
}

// One page in passages of PASSAGE_CHARS at most: each passage keeps the heading it sits under, long
// sections are cut at paragraph ends, and a paragraph longer than a passage at sentence ends.
// `headings` lists the headings written since the passage before it, so a heading directly under another one, such as
// "Price" under "Starter plan", keeps both. A passage that goes on with its section has none.
/** @param {Page} page @returns {(Passage & { headings?: string[] })[]} */
export function passagesOf(page) {
  const passages = [];
  let heading = page.title;
  let headings = [];
  let buffer = '';
  const flush = () => {
    if (buffer.trim()) {
      const opening = headings.length ? { headings } : {};
      passages.push({ url: page.url, title: page.title, heading, ...opening, text: buffer.trim() });
      headings = [];
    }
    buffer = '';
  };
  for (const block of page.text.split(/\n{2,}/)) {
    const headingMatch = /^#{1,6}\s+(.+)$/.exec(block.trim());
    if (headingMatch) {
      flush();
      heading = headingMatch[1].trim();
      headings.push(heading);
      continue;
    }
    for (const piece of piecesOf(block)) {
      if (buffer.length + piece.length > PASSAGE_CHARS) {
        flush();
      }
      buffer += `${piece}\n\n`;
    }
  }
  flush();
  return passages;
}

function countTerms(tokens) {
  const counts = {};
  for (const token of tokens) {
    counts[token] = (counts[token] ?? 0) + 1;
  }
  return counts;
}

// The index of every page: its passages with their term counts, and how many passages hold each term.
/** @param {Page[]} pages @param {string} [builtAt] @returns {SiteIndex} */
export function buildIndex(pages, builtAt = new Date().toISOString()) {
  const passages = pages.flatMap(passagesOf).map((passage) => {
    const titleTokens = tokenize(`${passage.title} ${passage.heading}`);
    const tokens = [...tokenize(passage.text), ...Array(TITLE_WEIGHT).fill(titleTokens).flat()];
    return { ...passage, length: tokens.length, terms: countTerms(tokens) };
  });
  const documentFrequency = {};
  for (const passage of passages) {
    for (const term of Object.keys(passage.terms)) {
      documentFrequency[term] = (documentFrequency[term] ?? 0) + 1;
    }
  }
  const averageLength = passages.reduce((sum, passage) => sum + passage.length, 0) / (passages.length || 1);
  return { builtAt, pages: pages.length, averageLength, documentFrequency, passages };
}

function score(index, passage, terms) {
  return terms.reduce((sum, term) => {
    const frequency = passage.terms[term];
    if (!frequency) {
      return sum;
    }
    const holders = index.documentFrequency[term];
    const idf = Math.log(1 + (index.passages.length - holders + 0.5) / (holders + 0.5));
    const norm = frequency + K1 * (1 - B + B * (passage.length / index.averageLength));
    return sum + idf * ((frequency * (K1 + 1)) / norm);
  }, 0);
}

// The best passages for a query, one per page section, each with its page address.
/** @param {SiteIndex} index @param {string} query @param {number} [limit] @returns {Passage[]} */
export function searchIndex(index, query, limit = 5) {
  const terms = [...new Set(tokenize(query))];
  if (!terms.length) {
    return [];
  }
  return index.passages
    .map((passage) => ({ passage, score: score(index, passage, terms) }))
    .filter((hit) => hit.score > 0)
    .sort((left, right) => right.score - left.score)
    .slice(0, limit)
    .map(({ passage }) => ({ title: passage.title, heading: passage.heading, url: passage.url, text: passage.text }));
}

// A whole page of the index, by its address path, for a follow up question about one page. The headings that open
// each passage are written back above it: without them, the plans of a pricing page come back as paragraphs with
// nothing that says which plan each price belongs to.
/** @param {SiteIndex} index @param {string} url @returns {Page | null} */
export function pageText(index, url) {
  const passages = index.passages.filter((passage) => passage.url === url);
  if (!passages.length) {
    return null;
  }
  const parts = passages.flatMap((passage) => [...(passage.headings ?? []), passage.text]);
  return { title: passages[0].title, url, text: parts.join('\n\n') };
}

// One part of a page, from start, of size characters at most. A page that does not fit in one part gives
// its whole length and, until the last part, next_start and a note that says in words where the next part
// starts. They come before the text, so the model reads that the text goes on before it reads the text: a
// model given a text that stops with no sign answers that the page does not hold what comes after the cut.
/**
 * @param {SiteIndex} index @param {string} url @param {number} start @param {number} size
 * @returns {{ title: string, url: string, length?: number, next_start?: number, note?: string, text: string }
 *   | null}
 */
export function pagePart(index, url, start, size) {
  const page = pageText(index, url);
  if (!page) {
    return null;
  }
  const { length } = page.text;
  const reach = Math.min(length, start + size);
  // A part does not end between the two halves of a character written as a surrogate pair.
  const end = reach < length && /[\uD800-\uDBFF]/.test(page.text[reach - 1]) ? reach - 1 : reach;
  const part = { title: page.title, url };
  if (start > 0 || length > size) {
    part.length = length;
  }
  if (end < length) {
    part.next_start = end;
    // The note names no tool: the site's policy may keep tool names out of the results, and would refuse it.
    part.note = `This part holds characters ${start} to ${end} of ${length}. The text goes on: call this tool `
      + `again with path ${url} and start ${end} to read the next part before you answer from this text.`;
  }
  return { ...part, text: page.text.slice(start, end) };
}
