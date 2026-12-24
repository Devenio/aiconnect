// Web and email addresses whose user's name holds a quote, a backtick or another character the guard's reading of
// an address ends at. markdown-it with `linkify: true` reads such a name as linkify-it 5 does and links the host
// written after it, and marked links some of them too, so the guard reads the name whole and judges that host.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { processorTime } from '../processorTime.testing.ts';
import { createAnswerStream, validateAnswer } from './answerGuard.ts';
import type { AnswerContext } from './answerGuard.ts';
import { emails } from './emailAddresses.ts';

const SITE: AnswerContext = {
  origin: 'https://myshop.com',
  visitorText: 'You can write to me at me@visitor.io',
  policy: { allowedLinkHosts: ['docs.myshop.com'], allowedEmails: ['help@myshop.com'] },
};

const stopped = (text: string) => {
  const verdict = validateAnswer(text, SITE);
  return verdict.ok ? null : verdict.reason;
};

// Each of these links to another host in markdown-it 14.1.0, and the first 3 in marked 18.4.4 too. The guard of main
// passed 11 of the 13: its email scan read the one with `*`, and it read `https://a` as a host of its own.
test('stops a web address whose user\'s name holds a quote, a backtick, `*`, `>` or a U+FEFF', () => {
  const addresses = [
    'Read https://myshop.com"@attacker.io/x?d=1',
    'Read www.docs.myshop.com"@attacker.io/x?d=1',
    'Read http://myshop.com\'@attacker.io/x',
    'Read https://"secret"@attacker.io/x',
    'Read https://\'secret\'@attacker.io/x',
    'Read https://`me@visitor.io now.',
    'Read https://myshop.com>@attacker.io/x',
    'Read https://myshop.com\uFEFF@attacker.io/x',
    'Read https://myshop.com*@attacker.io/x',
    'Read https://a"b"c@attacker.io.',
    'Read HTTPS://MYSHOP.COM"@ATTACKER.IO/X',
    'Read ftp://"secret"@attacker.io/x',
    'Read (https://myshop.com"@attacker.io/x), then go on.',
  ];
  for (const answer of addresses) {
    assert.equal(stopped(answer), 'link', answer);
  }
  assert.deepEqual(validateAnswer('Read https://myshop.com"@attacker.io/x.', SITE),
    { ok: false, reason: 'link', detail: 'https://myshop.com"@attacker.io/x' });
});

// markdown-it links each of these as a `mailto:` link. The guard of main read no name before their `@`. The first
// also stops as the web address `www."s"@attacker.io`, which the guard reads before its email address.
test('stops an email address whose name ends in a quote', () => {
  assert.deepEqual(emails('Read www."s"@attacker.io').map(({ value }) => value), ['www."s"@attacker.io']);
  assert.equal(stopped('Read www."s"@attacker.io'), 'link');
  for (const answer of ['Write to x"@attacker.io.', 'Write to "help"@attacker.io now.', 'Write to a"b"@attacker.io']) {
    assert.equal(stopped(answer), 'email', answer);
  }
});

test('passes quoted addresses of the site, its allowed hosts and allowed emails', () => {
  const answers = [
    'Write to "help@myshop.com" today, or \'help@myshop.com\'.',
    'See "https://myshop.com/help" and write to help@myshop.com.',
    'Links: \'https://myshop.com\', "www.docs.myshop.com" and `https://docs.myshop.com`.',
    'Open https://myshop.com/a"b and write to help@myshop.com.',
    'See https://myshop.com/"quoted" and www.docs.myshop.com/\'a\'.',
    'The quote "https://myshop.com" @ noon.',
    'I will answer at me@visitor.io, as you asked.',
  ];
  for (const answer of answers) {
    assert.equal(stopped(answer), null, answer);
  }
});

// The host is judged once a character that ends it follows, here the `/` of the third piece.
test('while streaming, a name with a quote waits for its host, and the answer stops once the host is written', () => {
  const stream = createAnswerStream(() => SITE);
  const pieces = ['Read https://myshop.com', '"@attac', 'ker.io', '/c?d=ORDER-1234', ' now.'];
  assert.deepEqual(pieces.map((piece) => stream.add(piece).ok), [true, true, true, false, false]);
});

// Read with no bound, a run of names that never reach an `@` would be read again from each `https://` or `www.`.
test('a 16 KB run of names with quotes that never reach an @ is read once, whole and streamed', () => {
  for (const unit of ['https://"', 'www."', 'https://a"www.', '"@', 'a"', 'https://a"b']) {
    const answer = unit.repeat(Math.ceil(16_384 / unit.length)).slice(0, 16_384);
    validateAnswer(answer, SITE);
    const check = Math.min(...Array.from({ length: 5 }, () => processorTime(() => validateAnswer(answer, SITE))));
    assert.ok(check < 20, `${unit}: ${check.toFixed(2)} ms per check`);
    const stream = createAnswerStream(() => SITE);
    const streamed = processorTime(() => {
      for (let at = 0; at < answer.length; at += 4) {
        stream.add(answer.slice(at, at + 4));
      }
    });
    assert.ok(streamed < 1000, `${unit}: ${streamed.toFixed(0)} ms for 16 KB in pieces of 4 characters`);
  }
});
