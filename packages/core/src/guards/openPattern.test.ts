// Where a search of a growing text resumes: every match before it is the same in any longer text, so a search
// that resumes there finds the matches a search of the whole text finds, as the answer guard needs while an
// answer streams.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { firstOpen, matchesFrom, openSearch, testFrom } from './openPattern.ts';

const PATTERNS = [
  /crm_[a-z]+/gi, /tenantRecords/i, /\bpostgres\b/i, /\b[a-f0-9]{4}\b/i, /\{\s*"[a-zA-Z_]\w*"\s*:/i, /x$/g, /a\B/g,
  /ab*c|a(?=bd)/g, /foo(?!bar)/g, /(?<=a)b+/g, /a{2,3}b?/g, /(?:ab|a)(?:c|bc)/g, /(?i:ab)c/g, /[^ab]{2}$/m, /.a/su,
  /\]\(\s*(?:<([^<>\n]*)>|<?((?:[^()\s>]|\([^()\s>]*\)|\()+))/g, /<([a-z][a-z\d+.-]{1,31}:[^\s<>]*)>/gi,
  /^[\t >*+\-\d.)]*\[(?:\\.|[^\\[\]])+\]:(?=[\s>]*(?:<([^<>\n]*)>|(\S+)))/gmd, /[[a-z]--[aeiou]]{2}/v,
  /(?=[a-c])(?:\w|_){1,3}(?<!_)x/g, /(?:(?:a)b)+(?:c|d)(?:x)?/g, /(?:[ab](?!c)|(?=d)\w)(?:<|>)(?=\/)/g, /(?:a|)b?/g,
];
const PIECES = ['a', 'b', 'c', 'd', 'x', '_', ' ', '\n', '"', '{', ':', '<', '>', '/', '(', ')', '[', ']', 'f', 'o',
  'r', 'crm_', 'postgres', '](', '\\', '0', 'e', 'tenantRecords', '[r]:', '<s:x', 'bd', 'bar'];

// Texts drawn with a fixed seed, so a failure names the same text on every run.
function randomTexts(count: number, seed: number): string[] {
  let state = seed;
  const next = () => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return state / 2147483648;
  };
  return Array.from({ length: count }, () => Array.from({ length: 1 + Math.floor(next() * 24) },
    () => PIECES[Math.floor(next() * PIECES.length)]).join(''));
}

const described = (match: RegExpExecArray) => `${match.index}:${match.join('|')}`;

test('a search resumed at each length finds the matches of a search of the whole text, and the same first one', () => {
  for (const re of PATTERNS) {
    const search = openSearch(re);
    const whole = new RegExp(re.source, `${re.flags.replace('g', '')}g`);
    for (const text of randomTexts(300, 3)) {
      let kept: string[] = [];
      let resume = 0;
      let tested = 0;
      for (let length = 1; length <= text.length; length += 1) {
        const prefix = text.slice(0, length);
        const found = matchesFrom(search, prefix, resume);
        const expected = [...prefix.matchAll(whole)].map(described);
        assert.deepEqual([...kept, ...found.found.map(described)], expected, `${re} on ${JSON.stringify(prefix)}`);
        kept = [...kept, ...found.found.filter((match) => match.index < found.resume).map(described)];
        resume = found.resume;
        const test = testFrom(search, prefix, tested);
        assert.equal(test.matched, expected.length > 0, `${re} tests ${JSON.stringify(prefix)}`);
        tested = test.matched ? tested : test.resume;
      }
    }
  }
});

test('a search resumes where a match may still begin, and at the text\'s end when none may', () => {
  const link = openSearch(/\]\(\s*(?:<([^<>\n]*)>|<?([^()\s>]+))/g);
  assert.equal(firstOpen(link, 'See [a](https://x.example/a) and [b](  ', 0), 35);
  assert.equal(firstOpen(link, 'See [a](https://x.example/a) then more.', 0), 39);
  assert.equal(firstOpen(link, 'See [a](<https://x.example/a b', 0), 6);
  // Read as written, the bare destination ends at the space, but the angle bracket may still close.
  assert.equal(firstOpen(openSearch(/foo(?=bar)/), 'a fooba', 0), 2);
  // A lookahead of one character is read where it stands, so a run no match can start at is not open.
  assert.equal(firstOpen(openSearch(/(?=a)\w+!/), '_bc xab', 0), 5);
  assert.equal(firstOpen(openSearch(/(?=a)\w+!/), '_bc xb', 0), 6);
});

test('a pattern with a backreference is read again from where it started, as a search of the whole text', () => {
  const search = openSearch(/(a)\1/);
  assert.equal(search.open, null);
  assert.equal(testFrom(search, 'xa', 0).resume, 0);
  assert.equal(testFrom(search, 'xaa', 0).matched, true);
});
