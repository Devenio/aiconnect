// The search index of the RAG chatbot skill reads the Turkish dotless "ı" as "i". Lower casing "I" gives "i", so
// without this a word such as "ışıklı" missed the page that starts it with a capital, "Işıklı".

import assert from 'node:assert/strict';
import test from 'node:test';
import { buildIndex, searchIndex } from './siteIndex.mjs';

// Whether a search for `query` finds a page that holds only `text`.
function finds(text, query) {
  const index = buildIndex([{ url: '/page', title: '', text }], '2026-01-01T00:00:00.000Z');
  return searchIndex(index, query).length === 1;
}

test('a Turkish word finds its page in small letters, with a capital first letter and in capitals', () => {
  for (const forms of [['ışıklı', 'Işıklı', 'IŞIKLI'], ['satış', 'Satış', 'SATIŞ'], ['ısparta', 'Isparta', 'ISPARTA'],
    ['iade', 'İade', 'İADE']]) {
    for (const written of forms) {
      for (const query of forms) {
        assert.ok(finds(`${written} 2026`, query), `the page says ${written}, the visitor asks ${query}`);
      }
    }
  }
});

test('a Turkish word typed on a keyboard without "ı" finds its page', () => {
  assert.ok(finds('Kırmızı ayraç', 'kirmizi'));
});

test('two different Turkish words stay apart', () => {
  assert.ok(!finds('Kırmızı ayraç', 'mavi'));
});
