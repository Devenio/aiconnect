// The inline runs of one line of the answer: what reads as bold, italic, code, a link or an escape, what stays
// text while it streams, and that every link drawn is an address the answer guard read.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateAnswer } from '@tensorpass/aiconnect';
import { inlineRuns, onSite } from './answerInline.ts';
import type { InlineRun } from './answerInline.ts';

test('bold, italic, code and links become runs, the rest stays text', () => {
  assert.deepEqual(inlineRuns('Try **Piranesi**, a *calm* read: `search_books` [more](https://example.com/p).'), [
    { kind: 'text', text: 'Try ' },
    { kind: 'strong', runs: [{ kind: 'text', text: 'Piranesi' }] },
    { kind: 'text', text: ', a ' },
    { kind: 'em', runs: [{ kind: 'text', text: 'calm' }] },
    { kind: 'text', text: ' read: ' },
    { kind: 'code', text: 'search_books' },
    { kind: 'text', text: ' ' },
    { kind: 'link', runs: [{ kind: 'text', text: 'more' }], href: 'https://example.com/p' },
    { kind: 'text', text: '.' },
  ]);
});

test('a bare address becomes a link labelled with its host and path, without the closing punctuation', () => {
  assert.deepEqual(inlineRuns('Start here: https://www.llb-auction.com/valuation.'), [
    { kind: 'text', text: 'Start here: ' },
    {
      kind: 'link',
      runs: [{ kind: 'text', text: 'llb-auction.com/valuation' }],
      href: 'https://www.llb-auction.com/valuation',
      address: true,
    },
    { kind: 'text', text: '.' },
  ]);
  assert.deepEqual(inlineRuns('(www.example.com/menu/)'), [
    { kind: 'text', text: '(' },
    {
      kind: 'link', runs: [{ kind: 'text', text: 'example.com/menu' }], href: 'https://www.example.com/menu/',
      address: true,
    },
    { kind: 'text', text: ')' },
  ]);
});

test('a title after a link is not part of its address, so a pair of parentheses stays whole', () => {
  const href = 'https://en.wikipedia.org/wiki/Mercury_(planet)';
  assert.deepEqual(inlineRuns(`[Mercury](${href} "planet")`), [
    { kind: 'link', runs: [{ kind: 'text', text: 'Mercury' }], href },
  ]);
  assert.deepEqual(inlineRuns(`[Mercury](${href} 'planet')`), [
    { kind: 'link', runs: [{ kind: 'text', text: 'Mercury' }], href },
  ]);
  assert.deepEqual(inlineRuns('[menu](https://cafe.example/menu "today")'), [
    { kind: 'link', runs: [{ kind: 'text', text: 'menu' }], href: 'https://cafe.example/menu' },
  ]);
  assert.deepEqual(inlineRuns('[menu](<https://cafe.example/menu>)'), [
    { kind: 'link', runs: [{ kind: 'text', text: 'menu' }], href: 'https://cafe.example/menu' },
  ]);
  assert.deepEqual(inlineRuns('[book]( /books/piranesi )'), [
    { kind: 'link', runs: [{ kind: 'text', text: 'book' }], href: '/books/piranesi' },
  ]);
  assert.deepEqual(inlineRuns(`[Mercury](<${href}> (planet))`), [
    { kind: 'link', runs: [{ kind: 'text', text: 'Mercury' }], href },
  ]);
  assert.deepEqual(inlineRuns('![menu](https://cafe.example/menu.png "today") ok'), [
    { kind: 'text', text: 'menu' },
    { kind: 'text', text: ' ok' },
  ]);
});

test('every link the module draws is an address the answer guard read in the same answer', () => {
  const answers = [
    '[Mercury](https://en.wikipedia.org/wiki/Mercury_(planet) "planet")',
    '[Mercury](https://en.wikipedia.org/wiki/Mercury_(planet)',
    '[menu](https://cafe.example/menu (today)) and [<menu>](<https://cafe.example/menu_(b>)',
    '[menu](<https://cafe.example/menu)',
    '[menu](<https://cafe.example/menu>"today")',
  ];
  for (const answer of answers) {
    const hrefs = inlineRuns(answer).flatMap((run) => (run.kind === 'link' ? [run.href] : []));
    assert.ok(hrefs.length > 0, answer);
    // The guard stops an answer on any address its tools did not return, so an answer whose tools returned
    // exactly the module's links passes only when the guard read those addresses and no other.
    assert.deepEqual(validateAnswer(answer, { toolResults: [JSON.stringify(hrefs)] }), { ok: true }, answer);
  }
  assert.deepEqual(inlineRuns('[menu](<https://cafe.example/menu)').map((run) => run.kind), [
    'text', 'link', 'text',
  ]);
  // A CommonMark renderer reads on past the `>` and links menu%3Etoday, and keeps the space of an address in
  // angle brackets, so the guard stops both, though the module draws only the address before them.
  for (const answer of ['[menu](https://cafe.example/menu>today)', '[menu](<https://cafe.example/menu today>)']) {
    const hrefs = inlineRuns(answer).flatMap((run) => (run.kind === 'link' ? [run.href] : []));
    assert.equal(validateAnswer(answer, { toolResults: [JSON.stringify(hrefs)] }).ok, false, answer);
  }
});

test('an address keeps the parentheses it holds in pairs, and an unpaired one closes it', () => {
  const href = 'https://en.wikipedia.org/wiki/Mercury_(planet)';
  assert.deepEqual(inlineRuns(`Read [Mercury](${href}) or (${href}).`), [
    { kind: 'text', text: 'Read ' },
    { kind: 'link', runs: [{ kind: 'text', text: 'Mercury' }], href },
    { kind: 'text', text: ' or (' },
    { kind: 'link', runs: [{ kind: 'text', text: 'en.wikipedia.org/wiki/Mercury_(planet)' }], href, address: true },
    { kind: 'text', text: ').' },
  ]);
  assert.deepEqual(inlineRuns('![Mercury](https://img.example/Mercury_(planet).png) seen'), [
    { kind: 'text', text: 'Mercury' },
    { kind: 'text', text: ' seen' },
  ]);
});

test('an address in angle brackets is a link without its brackets, and another scheme stays as written', () => {
  assert.deepEqual(inlineRuns('See <https://example.com/menu>, or write to <mailto:help@example.com>.'), [
    { kind: 'text', text: 'See ' },
    { kind: 'link', runs: [{ kind: 'text', text: 'example.com/menu' }], href: 'https://example.com/menu', address: true },
    { kind: 'text', text: ', or write to ' },
    {
      kind: 'link', runs: [{ kind: 'text', text: 'help@example.com' }], href: 'mailto:help@example.com', address: true,
    },
    { kind: 'text', text: '.' },
  ]);
  assert.deepEqual(inlineRuns('<https://example.com/a.b,c>'), [
    { kind: 'link', runs: [{ kind: 'text', text: 'example.com/a.b,c' }], href: 'https://example.com/a.b,c', address: true },
  ]);
  // A mail autolink with no address would draw an empty link, so it stays text.
  const texts = ['<javascript:alert(1)>', 'a <b> c', '\x60<https://example.com>\x60', '<mailto:>', '<https:>'];
  for (const text of texts) {
    assert.ok(inlineRuns(text).every((run) => run.kind !== 'link'), text);
  }
});

test('a bare address and an autolink draw in a browser without URL.canParse, such as Safari before 17.0', (t) => {
  const lines = [
    'Start here: https://www.example.com/menu.',
    'Or www.example.com/menu, or <https://example.com/menu>, or <mailto:help@example.com>.',
    'A plain line with no address.',
    '<https:> stays text.',
  ];
  const drawn = lines.map((line) => inlineRuns(line));
  const native = Object.getOwnPropertyDescriptor(URL, 'canParse')!;
  Reflect.deleteProperty(URL, 'canParse');
  t.after(() => Object.defineProperty(URL, 'canParse', native));
  assert.deepEqual(lines.map((line) => inlineRuns(line)), drawn);
});

test('the address of an autolink the module draws is the one the answer guard read', () => {
  const answer = 'See <https://cafe.example/menu> and <https://cafe.example/a_(b>.';
  const hrefs = inlineRuns(answer).flatMap((run) => (run.kind === 'link' ? [run.href] : []));
  assert.deepEqual(hrefs, ['https://cafe.example/menu', 'https://cafe.example/a_(b']);
  assert.equal(validateAnswer(answer, { toolResults: [JSON.stringify(hrefs)] }).ok, true);
  assert.equal(validateAnswer(answer).ok, false);
});

test('a <br> breaks the line inside bold words and a link\'s words, and any other tag stays text', () => {
  const lineBreak: InlineRun = { kind: 'text', text: '\n' };
  assert.deepEqual(inlineRuns('**1 user<br>5 GB** and [a<BR/>b](https://a.com)'), [
    { kind: 'strong', runs: [{ kind: 'text', text: '1 user' }, lineBreak, { kind: 'text', text: '5 GB' }] },
    { kind: 'text', text: ' and ' },
    { kind: 'link', runs: [{ kind: 'text', text: 'a' }, lineBreak, { kind: 'text', text: 'b' }], href: 'https://a.com' },
  ]);
  // An escaped bracket and an escaped backtick are read before the tag, as a code span is.
  assert.deepEqual(inlineRuns('x\\<br>y'), [
    { kind: 'text', text: 'x' }, { kind: 'text', text: '<' }, { kind: 'text', text: 'br>y' },
  ]);
  assert.deepEqual(inlineRuns('\\\x60x<br />y \x60a<br>b\x60'), [
    { kind: 'text', text: '\x60' }, { kind: 'text', text: 'x' }, lineBreak, { kind: 'text', text: 'y ' },
    { kind: 'code', text: 'a<br>b' },
  ]);
  for (const text of ['<br onclick=x>', '<b>bold</b>', '<script>alert(1)</script>', '<img src=x>', '<brr>', '<br']) {
    assert.ok(inlineRuns(text).every((run) => run.kind === 'text' && run.text !== '\n'), text);
  }
});

test('a long address label keeps its host, its first segments and its last, and its link the whole address', () => {
  const href = 'https://example.com/sales/2026/modern-and-contemporary-art/lot-118?ref=chat';
  const [run] = inlineRuns(href);
  assert.equal(run.kind === 'link' && run.href, href);
  assert.deepEqual(run.kind === 'link' && run.runs, [{ kind: 'text', text: 'example.com/sales/2026/…/lot-118' }]);
});

// The label's text, for an address whose label is drawn as one run.
const labelText = (href: string): string => {
  const [run] = inlineRuns(href);
  assert.ok(run.kind === 'link' && run.runs.length === 1 && run.runs[0].kind === 'text', href);
  return run.kind === 'link' && run.runs[0].kind === 'text' ? run.runs[0].text : '';
};

test('an address label keeps the name of its page whole, where it lost the end of the word', () => {
  const runs = inlineRuns('See https://tensorpass.app/docs/modules/web-components.');
  assert.deepEqual(runs.map((run) => (run.kind === 'link' ? run.runs : run)), [
    { kind: 'text', text: 'See ' },
    [{ kind: 'text', text: 'tensorpass.app/docs/…/web-components' }],
    { kind: 'text', text: '.' },
  ]);
});

test('an address label of 40 characters stays whole, and one of 41 is shortened', () => {
  assert.equal(labelText(`https://example.com/docs/${'b'.repeat(23)}`), `example.com/docs/${'b'.repeat(23)}`);
  assert.equal(labelText(`https://example.com/docs/${'b'.repeat(24)}`), `example.com/…/${'b'.repeat(24)}`);
});

test('an address whose host and last segment pass the limit is cut at its end', () => {
  assert.equal(labelText(`https://example.com/a/${'b'.repeat(40)}`), `example.com/a/${'b'.repeat(25)}…`);
  assert.equal(labelText(`https://example.com/${'b'.repeat(40)}`), `example.com/${'b'.repeat(27)}…`);
});

// The runs of an address label: its ASCII text, and each segment in another script drawn apart.
const ascii = (text: string): InlineRun => ({ kind: 'text', text });
const apart = (text: string): InlineRun => ({ kind: 'text', text, isolated: true });
const labelOf = (text: string) => {
  const [run] = inlineRuns(text);
  assert.equal(run.kind, 'link', text);
  return run.kind === 'link' ? run.runs : [];
};

test('an address in another script is labelled as it is written, each such segment drawn apart', () => {
  const addresses: [string, InlineRun[]][] = [
    ['https://shop.example/he/החזרות', [ascii('shop.example/he/'), apart('החזרות')]],
    ['https://shop.example/ar/الإرجاع', [ascii('shop.example/ar/'), apart('الإرجاع')]],
    ['https://shop.example/fr/numéros', [ascii('shop.example/fr/'), apart('numéros')]],
    ['https://shop.example/fr/num%c3%a9ros', [ascii('shop.example/fr/'), apart('numéros')]],
    ['https://shop.example/fr/nume%CC%81ros', [ascii('shop.example/fr/'), apart('nume\u0301ros')]],
    ['<https://shop.example/he/החזרות>', [ascii('shop.example/he/'), apart('החזרות')]],
    ['https://shop.example/عروض/2024/12', [ascii('shop.example/'), apart('عروض'), ascii('/2024/12')]],
    ['https://shop.example/he/החזרות/מבצעים', [ascii('shop.example/he/'), apart('החזרות'), ascii('/'), apart('מבצעים')]],
  ];
  for (const [text, label] of addresses) {
    const [run] = inlineRuns(text);
    assert.deepEqual(run, { kind: 'link', runs: label, href: text.replace(/^<|>$/g, ''), address: true }, text);
  }
});

test('a Hebrew letter keeps every mark it carries, as the shin of שַּׁבָּת carries three', () => {
  assert.deepEqual(labelOf('https://shop.example/he/שַּׁבָּת'), [ascii('shop.example/he/'), apart('שַּׁבָּת')]);
  assert.deepEqual(labelOf(`https://shop.example/a${'%CC%8D'.repeat(12)}`),
    [ascii('shop.example/'), apart(`a${'\u030d'.repeat(12)}`)]);
});

test('an address label shows letters, numbers and their marks decoded, and any other escape as written', () => {
  const addresses: [string, string][] = [
    ['https://shop.example/a%20b', 'shop.example/a%20b'],
    ['https://shop.example/a%E2%80%AEb', 'shop.example/a%E2%80%AEb'],
    ['https://shop.example/a%00b', 'shop.example/a%00b'],
    ['https://shop.example/a%E0%A4', 'shop.example/a%E0%A4'],
    ['https://shop.example/a%2Fb', 'shop.example/a%2Fb'],
    ['https://shop.example/a%2fb', 'shop.example/a%2fb'],
    ['https://shop.example/a%21b%2Ec', 'shop.example/a%21b%2Ec'],
    ['https://shop.example/%2541', 'shop.example/%2541'],
    ['https://shop.example/%E3%85%A4%E3%85%A4', 'shop.example/%E3%85%A4%E3%85%A4'],
    ['https://shop.example/%E2%A0%80', 'shop.example/%E2%A0%80'],
    ['https://shop.example/%E2%88%95paypal.com', 'shop.example/%E2%88%95paypal.com'],
    ['https://shop.example/%CC%B8b', 'shop.example/%CC%B8b'],
    ['https://shop.example/%F0%9F%98%80', 'shop.example/%F0%9F%98%80'],
  ];
  for (const [text, label] of addresses) {
    assert.deepEqual(labelOf(text), [ascii(label)], text);
  }
  // A Persian word keeps the escape of its zero width non joiner, U+200C, which draws nothing.
  assert.deepEqual(labelOf('https://shop.example/%D9%85%DB%8C%E2%80%8C%D8%AE%D9%88%D8%A7%D9%87%D9%85'),
    [ascii('shop.example/'), apart('می%E2%80%8Cخواهم')]);
});

test('an address label holds no invisible isolate character, so the text a visitor copies is the address', () => {
  const texts = [
    'https://shop.example/he/החזרות', 'https://shop.example/عروض/2024/12', `https://shop.example/${'𠀀'.repeat(40)}`,
  ];
  for (const text of texts) {
    const label = labelOf(text).map((run) => (run.kind === 'text' ? run.text : '')).join('');
    assert.doesNotMatch(label, /[\u2066-\u2069\u200e\u200f\u202a-\u202e]/u, text);
  }
});

test('an address and an autolink are links labelled with their address, and a link\'s own words are not', () => {
  const address = (text: string) => inlineRuns(text).flatMap((run) => (run.kind === 'link' ? [run.address] : []));
  assert.deepEqual(address('https://shop.example/menu <https://shop.example/a> <mailto:help@shop.example>'),
    [true, true, true]);
  assert.deepEqual(address('[https://shop.example/menu](https://shop.example/menu)'), [undefined]);
});

test('an address label keeps its host as the browser encodes it', () => {
  assert.deepEqual(labelOf('https://www.аpple.example/menu'), [ascii('xn--pple-43d.example/menu')]);
});

test('a long address in another script keeps its last segment whole and drawn apart after the …', () => {
  assert.deepEqual(labelOf('https://shop.example/عروض-الشتاء-الكبرى/2026/كتب-هادئة-للمساء'),
    [ascii('shop.example/…/'), apart('كتب-هادئة-للمساء')]);
});

test('a long address in another script is cut between whole characters', () => {
  assert.deepEqual(labelOf(`https://shop.example/${'𠀀'.repeat(40)}`),
    [ascii('shop.example/'), apart(`${'𠀀'.repeat(26)}…`)]);
});

const plain = (text: string): InlineRun => ({ kind: 'text', text });
const em = (...runs: InlineRun[]): InlineRun => ({ kind: 'em', runs });
const strong = (...runs: InlineRun[]): InlineRun => ({ kind: 'strong', runs });

test('bold words hold italic ones and italic words bold ones', () => {
  const lines: [string, InlineRun[]][] = [
    ['**I\'d pick *Piranesi* tonight**', [strong(plain('I\'d pick '), em(plain('Piranesi')), plain(' tonight'))]],
    ['**By the author of *Piranesi***', [strong(plain('By the author of '), em(plain('Piranesi')))]],
    ['***Piranesi* is calm**', [strong(em(plain('Piranesi')), plain(' is calm'))]],
    ['***Piranesi***', [strong(em(plain('Piranesi')))]],
    ['*I loved **Piranesi** most*', [em(plain('I loved '), strong(plain('Piranesi')), plain(' most'))]],
    ['***Piranesi** is calm*', [em(strong(plain('Piranesi')), plain(' is calm'))]],
    ['*Piranesi***Gilead**', [em(plain('Piranesi')), strong(plain('Gilead'))]],
    ['*Piranesi**', [em(plain('Piranesi')), plain('*')]],
    ['**Piranesi** and *Gilead*', [strong(plain('Piranesi')), plain(' and '), em(plain('Gilead'))]],
  ];
  for (const [line, runs] of lines) {
    assert.deepEqual(inlineRuns(line), runs, line);
  }
});

test('an asterisk with a space on both sides is text, inside bold and italic words too', () => {
  assert.deepEqual(inlineRuns('**2 * 12 = 24 euros**'), [strong(plain('2 * 12 = 24 euros'))]);
  assert.deepEqual(inlineRuns('*2 * 12* and 3 * 4'), [em(plain('2 * 12')), plain(' and 3 * 4')]);
});

test('bold words the stream has not closed yet show no word in italics that is not', () => {
  assert.deepEqual(inlineRuns('**I\'d pick *Pira'), [plain('**I\'d pick *Pira')]);
  assert.deepEqual(inlineRuns('**I\'d pick *Piranesi* to'), [
    plain('**I\'d pick '), em(plain('Piranesi')), plain(' to'),
  ]);
});

test('a link inside bold or italic text stays a link', () => {
  assert.deepEqual(inlineRuns('**[Free valuation](https://example.com/valuation)** or *https://example.com/sell*'), [
    {
      kind: 'strong',
      runs: [{ kind: 'link', runs: [{ kind: 'text', text: 'Free valuation' }], href: 'https://example.com/valuation' }],
    },
    { kind: 'text', text: ' or ' },
    {
      kind: 'em',
      runs: [
        { kind: 'link', runs: [{ kind: 'text', text: 'example.com/sell' }], href: 'https://example.com/sell', address: true },
      ],
    },
  ]);
});

test('a link\'s words keep their bold, italic and code, and hold no link of their own', () => {
  const href = 'https://example.com/piranesi';
  const answer = `Read [**Piranesi**](${href}), [*the* \x60npm\x60 page](${href}) or [${href}](${href}).`;
  assert.deepEqual(inlineRuns(answer), [
    { kind: 'text', text: 'Read ' },
    { kind: 'link', runs: [{ kind: 'strong', runs: [{ kind: 'text', text: 'Piranesi' }] }], href },
    { kind: 'text', text: ', ' },
    {
      kind: 'link',
      runs: [
        { kind: 'em', runs: [{ kind: 'text', text: 'the' }] },
        { kind: 'text', text: ' ' },
        { kind: 'code', text: 'npm' },
        { kind: 'text', text: ' page' },
      ],
      href,
    },
    { kind: 'text', text: ' or ' },
    { kind: 'link', runs: [{ kind: 'text', text: href }], href },
    { kind: 'text', text: '.' },
  ]);
});

// The runs as one string, each bold, italic and code run in its marks, so an escape reads as the text it shows.
function shown(runs: InlineRun[]): string {
  return runs.map((run) => {
    switch (run.kind) {
      case 'text':
        return run.text;
      case 'code':
        return `<code>${run.text}</code>`;
      case 'link':
        return `<a>${shown(run.runs)}</a>`;
      default:
        return `<${run.kind}>${shown(run.runs)}</${run.kind}>`;
    }
  }).join('');
}

test('a backslash before punctuation shows the punctuation alone, which opens no mark', () => {
  assert.equal(shown(inlineRuns('\\*Prices exclude VAT\\*')), '*Prices exclude VAT*');
  assert.equal(shown(inlineRuns('5 \\* 3 \\* 2 costs \\$30 \\- file\\_name')), '5 * 3 * 2 costs $30 - file_name');
  // An escaped bracket opens no link, and the address after it is a bare address, as GFM reads it.
  assert.equal(shown(inlineRuns('\\[not a link](https://example.com/p)')), '[not a link](<a>example.com/p</a>)');
  assert.equal(shown(inlineRuns('\\`not code\\`')), '`not code`');
  // An escaped asterisk inside bold or italic text is its text, and does not close it.
  assert.equal(shown(inlineRuns('*a \\* b* and **c \\* d**')), '<em>a * b</em> and <strong>c * d</strong>');
  // A backslash before a letter or a space, and a code span's backslashes, stay as written.
  assert.equal(shown(inlineRuns('C:\\Users and `C:\\*` and a \\ b')), 'C:\\Users and <code>C:\\*</code> and a \\ b');
});

test('a code span of two backticks or more holds single backticks, and shows none of its marks', () => {
  assert.deepEqual(inlineRuns('Run `` git log --format=`%h` `` now.'), [
    { kind: 'text', text: 'Run ' },
    { kind: 'code', text: 'git log --format=`%h`' },
    { kind: 'text', text: ' now.' },
  ]);
  // One space at each end is dropped, so a span can show a backtick alone. A run that closes nothing stays text.
  assert.equal(shown(inlineRuns('Wrap it in `` ` `` or ``a`b``, not ```c``')), 'Wrap it in <code>`</code> or '
    + '<code>a`b</code>, not ```c``');
  // An escaped backtick right before a span is its text, and the span still opens after it.
  assert.equal(shown(inlineRuns('\\``a`')), '`<code>a</code>');
  // A run that closes nothing leaves the spans of other lengths after it, and a span holds shorter and longer runs.
  assert.equal(shown(inlineRuns('`a ``b`` c')), '`a <code>b</code> c');
  assert.equal(shown(inlineRuns('```a``b`c``` ``')), '<code>a``b`c</code> ``');
});

test('an asterisk inside a code span neither ends bold or italic words nor opens any', () => {
  // A model writes a file pattern or a query in code inside bold words, and the code span is read first.
  assert.deepEqual(inlineRuns('**Match `*.ts` files** first'), [
    {
      kind: 'strong',
      runs: [{ kind: 'text', text: 'Match ' }, { kind: 'code', text: '*.ts' }, { kind: 'text', text: ' files' }],
    },
    { kind: 'text', text: ' first' },
  ]);
  assert.equal(shown(inlineRuns('*Run `ls *` now*')), '<em>Run <code>ls *</code> now</em>');
  assert.equal(shown(inlineRuns('**`a*b`** and *`c**d`*')),
    '<strong><code>a*b</code></strong> and <em><code>c**d</code></em>');
  // Bold words that close only inside a code span stay text, and the span is drawn.
  assert.equal(shown(inlineRuns('**a `b** c`')), '**a <code>b** c</code>');
  // A backslash inside a span escapes nothing, and a run that closes nothing holds no asterisk.
  assert.equal(shown(inlineRuns('**Open `C:\\*` now**')), '<strong>Open <code>C:\\*</code> now</strong>');
  assert.equal(shown(inlineRuns('**a `b** c')), '<strong>a `b</strong> c');
});

test('a mark the stream has not closed yet stays plain text', () => {
  assert.deepEqual(inlineRuns('Try ***Pira'), [{ kind: 'text', text: 'Try ***Pira' }]);
  assert.deepEqual(inlineRuns('Try **Pira'), [{ kind: 'text', text: 'Try **Pira' }]);
});

test('a link to a script or another scheme is kept as its text', () => {
  assert.deepEqual(inlineRuns('[open](javascript:void)'), [{ kind: 'text', text: '[open](javascript:void)' }]);
  assert.deepEqual(inlineRuns('[home](//evil.example)'), [{ kind: 'text', text: '[home](//evil.example)' }]);
  assert.deepEqual(inlineRuns('[book](/books/piranesi)'), [
    { kind: 'link', runs: [{ kind: 'text', text: 'book' }], href: '/books/piranesi' },
  ]);
});

test('an address that leaves the site once the browser resolves it is kept as its text', () => {
  const leaving = [
    '/\\evil.example/', '\\\\evil.example', '/\t/evil.example', 'https:/\\evil.example', 'data:text/html,x',
  ];
  for (const href of leaving) {
    assert.deepEqual(inlineRuns(`[open](${href})`).map((run) => run.kind), ['text'], href);
  }
  assert.deepEqual(inlineRuns('[top](#top) [up](../a)').filter((run) => run.kind === 'link').length, 2);
});

test('an image is never drawn: its description stays as text, and its address is dropped', () => {
  assert.deepEqual(inlineRuns('Status ![verified](https://attacker.example/p.png?d=1) ok'), [
    { kind: 'text', text: 'Status ' },
    { kind: 'text', text: 'verified' },
    { kind: 'text', text: ' ok' },
  ]);
});

// The single alternation the module read a line with before it read each mark where it starts, kept as the
// reference the scan must match. Its destination read on past `](`. The alternation kept a link's words as one
// string; the reference reads them with its own bold, code and italic, since a link's words hold no link and no
// bare address. A bare address is labelled by the module, whose labels the tests above check. Bold and italic are
// written here as the module reads them, with the other's marks inside.
const OLD_DESTINATION = String.raw`(?:[^()\s>]|\([^()\s>]*\)|\()+`;
const OLD_TAIL = (destination: string) => String.raw`\(\s*${destination}(?:\s+(?:"[^"]*"|'[^']*'|\([^()]*\)))?\s*\)`;
const OLD_ADDRESS = String.raw`(?:[^\s()\]>"'\x60*]*(?:\([^\s()\]>"'\x60*]*\)|[^\s)\]>"'\x60*.,;:!?]))+`;
// CommonMark's backslash escape of ASCII punctuation, read as the character alone. It is last, so the groups
// above keep their numbers. A run of text holds an escape whole.
const OLD_ESCAPE = String.raw`\\([!-/:-@[-\x60{-~])`;
const OLD_PLAIN = String.raw`(?:\\.|[^*\\\n])`;
const OLD_STRONG = String.raw`\*\*((?!\*\*)(?:${OLD_PLAIN}|\*(?:\\.|[^*\s\\])${OLD_PLAIN}*(?<!\s)\*`
  + String.raw`|(?<=\s)\*(?=\s))*)\*\*`;
const OLD_STRONG_PAIR = String.raw`\*\*${OLD_PLAIN}+\*\*`;
const OLD_EM = String.raw`\*((?=\\.|[^*\s\\]|${OLD_STRONG_PAIR})(?:${OLD_PLAIN}|${OLD_STRONG_PAIR}|(?<=\s)\*(?=\s))*`
  + String.raw`(?<!\s))\*(?!\*${OLD_PLAIN}+\*\*)`;
const OLD_INLINE = new RegExp([
  OLD_STRONG,
  String.raw`\x60([^\x60\n]+)\x60`,
  String.raw`!\[([^\]\n]*)\]${OLD_TAIL(`(?:<${OLD_DESTINATION}>|(?!<)${OLD_DESTINATION})`)}`,
  String.raw`\[([^\]\n]+)\]${OLD_TAIL(String.raw`(?:<(?=(?<angled>${OLD_DESTINATION})>)\k<angled>>`
    + String.raw`|(?!<)(?=(?<bare>${OLD_DESTINATION}))\k<bare>)`)}`,
  String.raw`\b((?:https?:\/\/|www\.)${OLD_ADDRESS})`,
  OLD_EM,
  OLD_ESCAPE,
].join('|'), 'gi');
const OLD_WORDS = new RegExp([
  OLD_STRONG,
  String.raw`\x60([^\x60\n]+)\x60`,
  OLD_EM,
  OLD_ESCAPE,
].join('|'), 'g');

function oldWordRun([, strong, code, em, escaped]: RegExpExecArray): InlineRun {
  if (escaped !== undefined) {
    return { kind: 'text', text: escaped };
  }
  if (code !== undefined) {
    return { kind: 'code', text: code };
  }
  return { kind: strong === undefined ? 'em' : 'strong', runs: oldRuns(strong ?? em, OLD_WORDS, oldWordRun) };
}

function oldRun(match: RegExpExecArray): InlineRun {
  const [whole, strong, code, imageText, linkText, angledHref, bareHref, address, em, escaped] = match;
  if (escaped !== undefined) {
    return { kind: 'text', text: escaped };
  }
  if (strong !== undefined || em !== undefined) {
    return { kind: strong === undefined ? 'em' : 'strong', runs: oldRuns(strong ?? em) };
  }
  if (code !== undefined || imageText !== undefined) {
    return code === undefined ? { kind: 'text', text: imageText } : { kind: 'code', text: code };
  }
  if (linkText !== undefined) {
    const href = angledHref ?? bareHref;
    const opens = /^(https?:\/\/|mailto:)/i.test(href) || onSite(href);
    const words = oldRuns(linkText, OLD_WORDS, oldWordRun);
    return opens ? { kind: 'link', runs: words, href } : { kind: 'text', text: whole };
  }
  return inlineRuns(address)[0];
}

function oldRuns(text: string, pattern = OLD_INLINE, run = oldRun): InlineRun[] {
  const runs: InlineRun[] = [];
  let cursor = 0;
  for (const match of text.matchAll(pattern)) {
    runs.push(...(match.index > cursor ? [{ kind: 'text' as const, text: text.slice(cursor, match.index) }] : []));
    runs.push(run(match));
    cursor = match.index + match[0].length;
  }
  return cursor < text.length ? [...runs, { kind: 'text', text: text.slice(cursor) }] : runs;
}

// Pieces that open, close and break marks, drawn with a fixed seed so a failure names the same line each run.
const PIECES = ['[', ']', '(', ')', '](', '![', '<', '>', ' ', '"', '\'', '*', '**', '\x60', 'a', '/p', '((', ']]',
  'https://e.example/', 'www.e.example', '.', ',', '\\', '\n'];

function randomLines(count: number, seed: number): string[] {
  let state = seed;
  const next = () => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return state / 2147483648;
  };
  return Array.from({ length: count }, () => Array.from({ length: 1 + Math.floor(next() * 16) },
    () => PIECES[Math.floor(next() * PIECES.length)]).join(''));
}

test('the scan reads a line as the alternation did, except a destination holding ](, which the guard stops', () => {
  const lines = ['[a[b](x)', '[a](x[b](/y))', '![a](x](y))', '**a [b](/c) *d***', '[a](<b>) [c]( d "e")',
    '[**a** *b* \x60c\x60](/p)', ...randomLines(30_000, 3)];
  for (const line of lines) {
    const same = JSON.stringify(inlineRuns(line)) === JSON.stringify(oldRuns(line));
    assert.ok(same || !validateAnswer(line).ok, JSON.stringify(line));
  }
});
