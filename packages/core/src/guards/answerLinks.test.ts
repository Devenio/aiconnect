// These tests check the links and email addresses the answer guard lets an answer give. The guard reads each host a
// site lists in allowedLinkHosts and each link's host in one form, so the way the site spelled a host changes nothing.
// A link to a host that only looks like a listed one stays blocked, and an entry that is empty or holds more than a
// host allows no link. An email address written right after words of a script that puts no space before it, such as
// Chinese, Japanese or Thai, is the address itself, for the visitor and for the answer (#415).

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { linkAllowed, validateAnswer } from './answerGuard.ts';
import type { AnswerContext } from './answerGuard.ts';

const listing = (...hosts: string[]): AnswerContext => ({
  salt: 'a7b3f9e2c1d4', origin: 'https://shop.test', policy: { allowedLinkHosts: hosts },
});

const allows = (entry: string, link: string) => linkAllowed(link, listing(entry));

test('a listed host allows its links whatever its case, its script or a final dot', () => {
  assert.equal(allows('Docs.Example.com', 'https://docs.example.com/guide'), true);
  assert.equal(allows('DOCS.EXAMPLE.COM', 'https://guides.docs.example.com/a'), true);
  assert.equal(allows('bücher.example', 'https://bücher.example/a'), true);
  assert.equal(allows('bücher.example', 'https://xn--bcher-kva.example/a'), true);
  assert.equal(allows('BÜCHER.example', 'https://bücher.example/a'), true);
  assert.equal(allows('магазин.рф', 'https://магазин.рф/a'), true);
  assert.equal(allows('商店.中国', 'https://商店.中国/a'), true);
  assert.equal(allows('example.com.', 'https://docs.example.com/guide'), true);
  assert.equal(allows('example.com.', 'https://example.com/guide'), true);
  assert.equal(allows('example.com', 'https://example.com./guide'), true);
  assert.deepEqual(validateAnswer('See [the guide](https://docs.example.com/guide).', listing('Docs.Example.com')), {
    ok: true,
  });
});

test('an entry with a final dot and an IPv6 entry allow the links they allowed before', () => {
  assert.equal(allows('example.com.', 'https://example.com./guide'), true);
  assert.equal(allows('example.com.', 'https://docs.example.com./guide'), true);
  assert.equal(allows('[::1]', 'https://[::1]/a'), true);
});

// Each host below looks like example.com and is another name in DNS. The escapes \u0430, \u0435 and \u0445 write
// the Cyrillic letters a, ie and ha, and \u3002 writes the ideographic full stop, which the parser reads as a dot.
const LOOKALIKES = [
  'https://ex\u0430mple.com/a',
  'https://xn--exmple-4nf.com/a',
  'https://\u0435\u0445ample.com/a',
  'https://xn--ample-ywe6i.com/a',
  'https://example.com.evil.example/a',
  'https://EXAMPLE.COM.evil.example/a',
  'https://ｅｘａｍｐｌｅ.com.evil.example/a',
  'https://example.com%2eevil.example/a',
  'https://example.com\u3002evil.example/a',
  'https://example.com../a',
  'https://evil.example./a',
  'https://evil.example../a',
  'https://evilexample.com/a',
  'https://example.com@evil.example/a',
  'https://evil.example\\.example.com/a',
  'https://evil.example#.example.com',
  'https://evil.example?.example.com',
  'https://evil.example/example.com',
];

test('a host that only looks like a listed one stays outside the list, however the entry is written', () => {
  for (const entry of ['example.com', 'Example.com', 'example.com.', 'EXAMPLE.COM.', 'ｅｘａｍｐｌｅ.com']) {
    for (const link of LOOKALIKES) {
      assert.equal(allows(entry, link), false, `${entry} ${link}`);
    }
  }
  for (const link of ['https://bucher.example/a', 'https://xn--bcher-kva.example.evil.example/a',
    'https://bü\u200Dcher.example/a', 'https://bücher.example../a']) {
    assert.equal(allows('bücher.example', link), false, link);
  }
});

test('an empty entry in allowedLinkHosts allows no host', () => {
  assert.equal(linkAllowed('https://other.example./p', listing('')), false);
  assert.equal(linkAllowed('https://other.example./p', listing('docs.example', '')), false);
  assert.equal(linkAllowed('https://docs.example/a', listing('docs.example', '')), true);
  assert.equal(validateAnswer('See https://other.example./p now.', listing('')).ok, false);
});

test('an entry that holds no host or more than a host allows no link', () => {
  const entries = ['.', ' ', 'https://docs.example.com', 'docs.example.com/a', 'docs.example.com:8443',
    'a@docs.example.com', 'docs.example.com?a', 'docs.example.com#a'];
  for (const entry of entries) {
    assert.equal(allows(entry, 'https://docs.example.com/a'), false, JSON.stringify(entry));
    assert.equal(allows(entry, 'https://other.example./a'), false, JSON.stringify(entry));
  }
});

// The email addresses an answer may give, written right after words of a script that puts no space before an address.
// The scan reads those words in the address's name, so the guard also compares the address from its ASCII name on.
const EMAIL_SITE: AnswerContext = {
  origin: 'https://shop.example',
  toolResults: ['[{"name":"Café Noa","email":"hello@cafe-noa.example"}]'],
  policy: { allowedEmails: ['help@shop.example'] },
};

const emailStopped = (text: string, context: AnswerContext = EMAIL_SITE) => {
  const verdict = validateAnswer(text, context);
  return verdict.ok ? null : verdict.reason;
};

test('the visitor\'s own address passes when they wrote it right after words of their language', () => {
  const visitorTexts = ['我的邮箱是jane.doe@example.com，请把确认邮件发给我', '邮箱：jane.doe@example.com',
    'メールはjane.doe@example.comです', 'อีเมลของฉันคือjane.doe@example.com'];
  for (const visitorText of visitorTexts) {
    const typed = { ...EMAIL_SITE, visitorText };
    assert.equal(emailStopped('好的，确认邮件会发送到 jane.doe@example.com。', typed), null, visitorText);
    // The answer gpt-4.1-mini gave in the issue's trace: the address after a full-width colon.
    assert.equal(emailStopped('订单确认邮件会发送到您的邮箱：jane.doe@example.com。', typed), null, visitorText);
    assert.equal(emailStopped('[发送](mailto:jane.doe@example.com)', typed), null, visitorText);
  }
});

test('the site\'s address and a tool\'s pass when the answer writes them right after a word', () => {
  for (const answer of ['如有问题请联系help@shop.example。', 'お問い合わせはhelp@shop.exampleまで。',
    'ติดต่อhelp@shop.example', 'צרו קשר בכתובתhelp@shop.example', '餐厅的邮箱是hello@cafe-noa.example。']) {
    assert.equal(emailStopped(answer), null, answer);
  }
});

test('an address after words of another script is stopped when its ASCII name is no allowed address either', () => {
  const typed = { ...EMAIL_SITE, visitorText: '我的邮箱是jane.doe@example.com' };
  // Another mailbox, and pieces of the typed address, which #380 stops.
  for (const answer of ['请联系evil@attacker.example', '邮箱：thief@evil.example', '请发到doe@example.com',
    '请发到e@example.com', '请发到jane.doe@example.co']) {
    assert.equal(emailStopped(answer, typed), 'email', answer);
  }
  // A name in another script is an address of its own, which the guard still reads and stops.
  assert.equal(emailStopped('请发到 数据@attacker.example', typed), 'email');
  assert.equal(emailStopped('请发到数据@example.com', typed), 'email');
});

test('the end of an address whose name holds a letter with an accent or of Cyrillic is another mailbox', () => {
  for (const [visitorText, answer] of [
    ['andré.martin@example.com', 'martin@example.com'], ['andrémartin@example.com', 'martin@example.com'],
    ['иван.petrov@example.com', 'petrov@example.com'], ['иванpetrov@example.com', 'petrov@example.com'],
    ['小明.wang@example.com', 'wang@example.com'], ['jane@example.com', 'éjane@example.com'],
  ]) {
    assert.equal(emailStopped(answer, { ...EMAIL_SITE, visitorText }), 'email', `${visitorText} gave ${answer}`);
    assert.equal(emailStopped(visitorText, { ...EMAIL_SITE, visitorText }), null, visitorText);
  }
});
