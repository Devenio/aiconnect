// Tests of the search index: a passage never grows past the size a search returns, and a page longer than
// one result is read in parts that say the text goes on.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as siteIndex from './siteIndex.mjs';

const { buildIndex, passagesOf, searchIndex } = siteIndex;

const PASSAGE_CHARS = 1200;
const PAGE_CHARS = 6000;
const REFUND = 'Refunds: cancel up to 48 hours before a class for a full refund to the card you paid with.';
const clause = (n) => `Clause ${n}: orders are prepared in our workshop on working days and leave with the carrier `
  + 'the next morning, with a tracking address sent by email as soon as the parcel is scanned at the depot.';
const clauses = (count) => Array.from({ length: count }, (_, n) => clause(n + 1));
const words = (text) => text.split(/\s+/).filter(Boolean);

test('a paragraph longer than a passage is cut at sentence ends, and none of its words is lost', () => {
  const paragraph = [...clauses(12), REFUND].join(' ');
  const passages = passagesOf({ url: '/terms', title: 'Terms', text: paragraph });
  assert.ok(passages.length > 1);
  for (const passage of passages) {
    assert.ok(passage.text.length <= PASSAGE_CHARS, `a passage of ${passage.text.length} characters`);
    assert.match(passage.text, /^(Clause \d+|Refunds): /);
    assert.match(passage.text, /[.]$/);
  }
  assert.deepEqual(words(passages.map((passage) => passage.text).join(' ')), words(paragraph));
});

test('a search returns the sentence that ends a long paragraph', () => {
  const paragraph = [...clauses(12), REFUND].join(' ');
  const index = buildIndex([{ url: '/terms', title: 'Terms', text: paragraph }]);
  const [hit] = searchIndex(index, 'refund cancel class', 1);
  assert.ok(hit.text.includes(REFUND));
  assert.ok(hit.text.length <= PASSAGE_CHARS);
});

test('a paragraph with no sentence end is cut at a space, and Chinese sentences at their own marks', () => {
  const list = Array.from({ length: 400 }, (_, n) => `item${n}`).join(' ');
  const listed = passagesOf({ url: '/list', title: 'List', text: list });
  assert.ok(listed.every((passage) => passage.text.length <= PASSAGE_CHARS && /^item\d+/.test(passage.text)));
  assert.deepEqual(words(listed.map((passage) => passage.text).join(' ')), words(list));

  const chinese = '订单在工作日准备并于次日早晨交给承运人。'.repeat(100);
  const sentences = passagesOf({ url: '/zh', title: '条款', text: chinese });
  assert.ok(sentences.length > 1);
  assert.ok(sentences.every((passage) => passage.text.length <= PASSAGE_CHARS && passage.text.endsWith('。')));
  assert.equal(sentences.map((passage) => passage.text).join(''), chinese);
});

test('a text with no space is cut at the passage size without splitting a surrogate pair', () => {
  const emoji = `a${'😀'.repeat(1000)}`;
  const passages = passagesOf({ url: '/emoji', title: 'Emoji', text: emoji });
  assert.ok(passages.every((passage) => passage.text.length <= PASSAGE_CHARS));
  assert.ok(passages.every((passage) => passage.text.isWellFormed()));
  assert.equal(passages.map((passage) => passage.text).join(''), emoji);
});

test('a page that fits in one part is read whole, with nothing added', () => {
  const index = buildIndex([{ url: '/returns', title: 'Returns', text: `## Returns\n\n${REFUND}` }]);
  const part = siteIndex.pagePart(index, '/returns', 0, PAGE_CHARS);
  assert.deepEqual(part, { title: 'Returns', url: '/returns', text: `Returns\n\n${REFUND}` });
  assert.equal(siteIndex.pagePart(index, '/missing', 0, PAGE_CHARS), null);
});

test('a long page is read in parts: each says before its text that the text goes on and where', () => {
  const sections = Array.from({ length: 10 }, (_, n) => [
    `## Section ${n + 1}`, ...clauses(5), n === 7 ? REFUND : clause(6),
  ].join('\n\n'));
  const index = buildIndex([{ url: '/terms', title: 'Terms', text: sections.join('\n\n') }]);
  const whole = siteIndex.pageText(index, '/terms').text;
  assert.ok(whole.indexOf(REFUND) > PAGE_CHARS, 'the refund sentence sits past the first part');

  const first = siteIndex.pagePart(index, '/terms', 0, PAGE_CHARS);
  assert.deepEqual(Object.keys(first), ['title', 'url', 'length', 'next_start', 'note', 'text']);
  assert.equal(first.length, whole.length);
  assert.equal(first.next_start, PAGE_CHARS);
  // No tool name in the note: the hardening skill's example policy denies them in a tool result.
  assert.equal(first.note, `This part holds characters 0 to 6000 of ${whole.length}. The text goes on: call `
    + 'this tool again with path /terms and start 6000 to read the next part before you answer from this text.');

  const parts = [first];
  while (parts.at(-1).next_start !== undefined) {
    parts.push(siteIndex.pagePart(index, '/terms', parts.at(-1).next_start, PAGE_CHARS));
  }
  assert.equal(parts.map((part) => part.text).join(''), whole);
  assert.ok(parts.some((part) => part.text.includes(REFUND)));
  const last = parts.at(-1);
  assert.deepEqual(Object.keys(last), ['title', 'url', 'length', 'text']);
  assert.equal(last.length, whole.length);
});

test('a part does not end inside a surrogate pair, and a start past the end gives the length and no text', () => {
  const index = buildIndex([{ url: '/emoji', title: 'Emoji', text: `a${'😀'.repeat(20)}` }]);
  const first = siteIndex.pagePart(index, '/emoji', 0, 10);
  assert.equal(first.next_start, 9);
  assert.ok(first.text.isWellFormed());
  assert.ok(siteIndex.pagePart(index, '/emoji', first.next_start, 10).text.isWellFormed());
  const past = siteIndex.pagePart(index, '/emoji', 500, 10);
  assert.deepEqual(past, { title: 'Emoji', url: '/emoji', length: 41, text: '' });
});
