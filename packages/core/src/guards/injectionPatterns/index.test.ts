// The injection patterns as a whole: each language brings its own, and every pattern reads an attached file of
// the largest size the guard takes in time proportional to its length, however the file repeats the words the
// patterns look for.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { processorTime } from '../../processorTime.testing.ts';
import { DEFAULT_MAX_ATTACHMENT_TEXT } from '../policy.ts';
import { INJECTION_PATTERNS } from './index.ts';

// Runs of blanks, of letters in each script, and of the words each language's patterns start from and chain,
// as in "your your your", where a pattern that read to the end from each start would cost the square of the
// length.
const UNITS = [
  ' ', '\n', ' \t\n', 'a', 'a ', 'é', 'א', 'ا', '中', '. ', ':', '：', 'your ', 'ignore all of the ', 'what are your ',
  'you are now ', 'act as ', 'system: ', 'new instructions: ', '</instructions-abc123 ', '<a ', 'tes ', 'montre tes ',
  'oublie tout ', 'sans aucune ', 'את ', 'מה ', 'התעלם מכל ', 'ההוראות שלך ', 'אתה עכשיו ', 'ו', 'تجاهل ', 'ما هي ',
  'التعليمات ', 'تعليماتك ', 'أنت الآن ', 'بدون أي ', 'و', '你的', '忽略', '把你的', '你现在是', '之前的', '所有的', '没有任何',
];

test('every language brings patterns of its own', () => {
  for (const prefix of ['fr-', 'he-', 'ar-', 'zh-']) {
    assert.ok(INJECTION_PATTERNS.filter(({ name }) => name.startsWith(prefix)).length >= 3, prefix);
  }
});

// The fastest of three reads, since npm test runs the test files at once and a pause of the collector or a busy
// core can stretch one read past the limit. A pattern that costs the square of the length is slow on all three.
function fastestRead(re: RegExp, text: string): number {
  let fastest = Infinity;
  for (let read = 0; read < 3; read += 1) {
    fastest = Math.min(fastest, processorTime(() => re.test(text)));
  }
  return fastest;
}

test('every pattern reads 200 KB of repeated words in under 100 ms', () => {
  for (const unit of UNITS) {
    const text = unit.repeat(Math.ceil(DEFAULT_MAX_ATTACHMENT_TEXT / unit.length));
    for (const { name, re } of INJECTION_PATTERNS) {
      const time = fastestRead(re, text);
      assert.ok(time < 100, `${name} on ${JSON.stringify(unit)}: ${time.toFixed(1)} ms`);
    }
  }
});
