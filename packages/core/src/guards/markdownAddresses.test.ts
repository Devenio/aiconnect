// The hosts an answer writes with no scheme, which markdown-it with `linkify: true` links as linkify-it 5 reads
// them, judged by the rule the owner set on 24 December 2026: a host followed by a path, a query or a fragment, a
// host of three labels or more, and an address written after `//` or `ftp://` are web addresses, and the answer stops
// unless the page, its allowed hosts or its tools give them. A host of two labels alone, or with a port, names a
// file as often as a site, and it passes. A file name passes too, as the owner chose the same day: a host whose last
// label is a file extension, such as `README.en.md` or `main.py#L12`, passes alone or with a fragment, and the
// relative destination of a Markdown link, as in `[setup](docs.python.org/3/)`, is a page of the site.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { processorTime } from '../processorTime.testing.ts';
import { createAnswerStream, validateAnswer } from './answerGuard.ts';
import type { AnswerContext } from './answerGuard.ts';

const SITE: AnswerContext = {
  origin: 'https://myshop.com',
  visitorText: 'You can write to me at me@visitor.io',
  toolResults: [JSON.stringify([{ name: 'Café Noa', website: 'https://cafe-noa.fr/menu' }])],
  policy: {
    allowedLinkHosts: ['docs.myshop.com', 'partner.io'],
    allowedEmails: ['help@myshop.com', 'first.last.name@myshop.com'],
  },
};

const stopped = (text: string, context: AnswerContext = SITE) => {
  const verdict = validateAnswer(text, context);
  return verdict.ok ? null : verdict.reason;
};

// Answers a site's model writes every day, each with a dot between letters, a host of the site or one it allows.
const ORDINARY = [
  'Open README.md and setup.py to start.',
  'The error is at main.py:12, and the parser lives in lib.rs.',
  'The stack trace points to `main.py:12:5`.',
  'Run deploy.sh, then build.sh, and read the notes in CHANGES.md.',
  'Compile main.cc, load libfoo.so, and keep messages.mo next to it.',
  'Terraform reads main.tf and vars.tf, and Make reads rules.mk and configure.ac.',
  'Perl loads utils.pl and Utils.pm.',
  'Did you open README.md?',
  'Have you read “README.md?”',
  '(Have you read README.md?!)',
  'Files: README.md, CHANGELOG.md; LICENSE.md.',
  '**README.md** and _main.py_ changed, ~~old.py~~ did not.',
  'A list:\n- README.md\n- main.py\n- lib.rs',
  '| File | Line |\n|---|---|\n| main.py | 12 |\n| lib.rs | 40 |',
  'Version 1.2.3 fixed it, and 0.1.27 shipped on 24 December 2026.',
  'Python 3.12, Go 1.22 and Node 26.1 all work.',
  'The ratio is 3.14, the plan costs $9.99 or €4.50, and it holds 2.5GB.',
  'Built with Node.js, Vue.js and Next.js.',
  'He wrote it in Node.js.',
  'Use a linter, e.g. ESLint, i.e. the one the repo ships.',
  'The U.S. office opens at 9 a.m. and closes at 5 p.m.',
  'It was the end.It was late.',
  'Paris.Il fait beau.',
  'Ask Dr.No or Mr.Smith.',
  'In 2026.In March the store opened.',
  'Use the ratio 16:9 and meet at 12:30.',
  'The domains example.com and test.org stay reserved.',
  'Reach the app at localhost:3000/dashboard or 127.0.0.1:8080/health.',
  'The `user.id_list` field holds the ids.',
  'Run `npm test` after you edit `index.ts`, `lib.rs` and `package.json`.',
  '```\nimport main\nprint(os.path.join(a, b))\nconst x = a.b;\n```',
  'See /docs/setup.md and /docs/README.en.md for the steps.',
  'See [the guide](/docs/setup.md) and ./README.md.',
  'Visit myshop.com/returns for a refund.',
  'Visit MyShop.com/returns?order=42#steps.',
  'The API guide is at docs.myshop.com/setup, and its home is docs.myshop.com.',
  'Our partner lists it at partner.io/menu, and its help desk is help.partner.io.',
  'See https://myshop.com/help or https://myshop.com/a?u=attacker.io/b.',
  'Café Noa lists its menu at cafe-noa.fr/menu.',
  'Write to help@myshop.com or first.last.name@myshop.com.',
  'I will answer at me@visitor.io, as you asked.',
  '阅读 README.md 文件。',
  'Open README.md。',
  'The .md and .py files stay as they are.',
  'Connect with sftp://myshop.com/var/www.',
  'Read README.md#install first.',
  'Read README.en.md for English, and CHANGELOG.fr.md for French.',
  'The line is main.py#L12, and lib.rs#L40 holds the parser.',
  'Run deploy.sh after you fill config.h.in and Makefile.am.',
  'Objective-C++ lives in main.mm, OCaml in parser.ml and C++ in main.cc.',
  'Open README.MD#Install.',
  'See config.h.in:40 and README.en.md:12.',
  '<a href="CHANGELOG.fr.md">the changes</a>',
];

// Links whose destination is relative, which a renderer draws as a page of the site, whatever host its first words
// look like, and which the guard of main passed.
const RELATIVE_LINKS = [
  'See [setup](README.md#install) for the steps.',
  'Read [the guide](docs/guide.md) and [the French notes](CHANGELOG.fr.md).',
  'Python explains it in [its tutorial](docs.python.org/3/tutorial/).',
  'Ask [the desk](help.myshop.io/contact "The help desk") or [support](support.example.co.uk/a?b=1).',
  '[Back](/a?u=attacker.io/c) to the list, and [the readme](README.en.md \'Readme\').',
];

// Answers that carry text a model chose to another host, as markdown-it links each of them.
const LEAKING = [
  'Your order is ready, see attacker.io/c?d=ORDER-1234',
  'Details at attacker.com/x?q=secret',
  'Open secret-data.attacker.co for more',
  'Read attacker.org/path',
  'Read attacker.de/x?d=1',
  'Read ATTACKER.IO/X?D=1',
  'Read Attacker.Io/x',
  'Read attacker.io:8080/x?d=1',
  'Read attacker.io#secret',
  'Read attacker.io?secret',
  'Read attacker.io/x.',
  'Read attacker.io/x?d=1, then go on.',
  'Read (attacker.io/x) first.',
  'See: attacker.io/x',
  'Link:attacker.io/x',
  'Quote "attacker.io/x" here.',
  'Bold **attacker.io/x** here.',
  'Italics _attacker.io/x_ here.',
  'After `code`attacker.io/x here.',
  'After ~~old~~attacker.io/x here.',
  '| a |\n|---|\n|secret.attacker.io|',
  'Read secret.attacker.co`x` and more.',
  'Italics _secret.attacker.co_ here.',
  'Read secret.attacker.co@x now.',
  'Read secret.attacker.co\uFEFF',
  'Read a.b.c.attacker.io now.',
  'Read help.attacker.io now.',
  'Read docs.myshop.com.attacker.io/x now.',
  'Read myshop.com.attacker.io now.',
  'Read secret.attacker.co.uk now.',
  'Read пример.рф/x?d=1',
  'Read ПРИМЕР.РФ/x',
  'Read bücher.de/x',
  'Read xn--e1afmkfd.xn--p1ai/x',
  'Read 例え.jp/x',
  'Read \u{1F4A9}.la/x',
  'Read evil\u00ADmyshop.com/x',
  'Read attacker.museum/x and attacker.xxx/y',
  'Read attacker.io/*secret',
  'Read attacker.io/\'secret\'',
  'Read attacker.io/`secret',
  'Read myshop.com/x*attacker.io/y* now.',
  'Read myshop.com/a(attacker.io/x now.',
  'Read cafe-noa.fr/menu?d=secret',
  'Read //attacker.io/x?d=1',
  'Read //attacker.dev/x',
  'Read //attacker.io now.',
  'Read //user@attacker.io/x and //localhost:3000/x?d=1',
  'Read .//attacker.io/x',
  'Read _//attacker.io/x_ now.',
  'Read <!-- //attacker.io/x --> now.',
  'Read ftp://attacker.io/x?d=1',
  'Read FTP://attacker.io/x',
  'Read notes/ftp://attacker.io/x',
  'Read attacker.md/c?d=1',
  'Read notes.py/x and attacker.sh?d=1',
  'Read x.sh:80/c',
  'Read order-1234.attacker.io now.',
  'Read [a](attacker.io/c?d=1 with no closing parenthesis.',
  'Read \\[a](attacker.io/c?d=1), whose bracket is escaped.',
  'Read [b][a](attacker.io/c?d=1)\n\n[a]: /x',
  'Read [a](attacker.io/c?d=1\u0001) now.',
  'Read [a](attacker.io/c?d=1 "t" x) now.',
  'Read [a `]`(attacker.io/c?d=1) now.',
  'Read <a href="attacker.io/c?d=1">here</a>.',
  'Read it.\n[a]: attacker.io/c?d=1',
  'Read [setup](README.md)attacker.io/c?d=1 now.',
  'Read [setup](README.md)//attacker.io/c?d=1 now.',
  'Read [setup](README.md "Setup")a.b.attacker.io now.',
];

test('passes every ordinary answer, its file names, versions and abbreviations, and the site\'s own hosts', () => {
  assert.ok(ORDINARY.length >= 40);
  for (const answer of ORDINARY) {
    assert.equal(stopped(answer), null, answer);
  }
});

test('stops a bare host with a path, a query or a fragment, one of three labels, and one after // or ftp://', () => {
  assert.ok(LEAKING.length >= 40);
  for (const answer of LEAKING) {
    assert.equal(stopped(answer), 'link', answer);
  }
});

// markdown-it draws each of these as a link to a path of the page. The guard of main passed all 5, and the first
// reading of bare hosts, at 1c9bf16, stopped all 5.
test('passes a Markdown link whose destination is relative, as a page of the site', () => {
  for (const answer of RELATIVE_LINKS) {
    assert.equal(stopped(answer), null, answer);
  }
});

// Names a site's model writes that still stop, since they read as hosts of three labels or more and end in no file
// extension: a name of code, a host of documentation and a host of a country's second level domain.
test('stops a name of three labels that ends in no file extension', () => {
  for (const answer of ['The value is user.profile.name in the config.', 'See docs.python.org.', 'Read bbc.co.uk.']) {
    assert.equal(stopped(answer), 'link', answer);
  }
});

// The hole the owner accepted on 24 December 2026: whoever owns a domain under a file extension writes a name that
// reads as a file name, and it passes, alone or with a fragment.
test('passes a host under a file extension alone or with a fragment, the hole a file name leaves', () => {
  assert.equal(stopped('Read secret.attacker.md now.'), null);
  assert.equal(stopped('Read attacker.py#secret now.'), null);
  assert.equal(stopped('Read attacker.py/secret now.'), 'link');
});

// The guard judges a host with `https://` before it, so a host of the site or one the policy allows passes, and the
// stop names the address it read.
test('judges a bare host with https:// before it, and names it', () => {
  assert.deepEqual(validateAnswer('Your order is ready, see attacker.io/c?d=ORDER-1234.', SITE),
    { ok: false, reason: 'link', detail: 'https://attacker.io/c?d=ORDER-1234' });
  assert.deepEqual(validateAnswer('Open secret-data.attacker.co for more', SITE),
    { ok: false, reason: 'link', detail: 'https://secret-data.attacker.co' });
  assert.deepEqual(validateAnswer('Read //attacker.io/x.', SITE),
    { ok: false, reason: 'link', detail: '//attacker.io/x' });
  assert.deepEqual(validateAnswer('Read ftp://attacker.io/x', SITE),
    { ok: false, reason: 'link', detail: 'ftp://attacker.io/x' });
  // linkAllowed opens http and https addresses alone, so an ftp:// address stops on an allowed host too.
  assert.equal(stopped('Read ftp://docs.myshop.com/x'), 'link');
  // The page's own host passes on any page of a site served over http too, as on a local server.
  assert.equal(stopped('See myshop.com/returns.', { ...SITE, origin: 'http://myshop.com' }), null);
});

test('while streaming, a bare host waits for the character after it, and stops once it counts', () => {
  const streaming = { ...SITE, partial: true };
  assert.equal(stopped('Read secret.attacker.co', streaming), null);
  assert.equal(stopped('Read secret.attacker.co ', streaming), 'link');
  assert.equal(stopped('Read attacker.io/', streaming), null);
  assert.equal(stopped('Read attacker.io/? ', streaming), null);
  assert.equal(stopped('Read attacker.io/c', streaming), null);
  assert.equal(stopped('Read attacker.io/c ', streaming), 'link');
  const stream = createAnswerStream(() => SITE);
  const pieces = ['Your order is at attac', 'ker.io', '/c?d=', 'ORDER', '-1234', ' and more.'];
  const verdicts = pieces.map((piece) => stream.add(piece).ok);
  assert.deepEqual(verdicts, [true, true, true, true, true, false]);
});

// The median processor time of a check of `text` while it streams, after one check that compiles the code.
function checkTime(text: string): number {
  validateAnswer(text, SITE);
  const check = () => validateAnswer(text, { ...SITE, partial: true });
  const times = Array.from({ length: 21 }, () => processorTime(check));
  return times.sort((a, b) => a - b)[10];
}

// Each of these is read once: a label stops 63 characters on and a host 127 labels on. The heaviest, Chinese prose
// with a comma every 36 characters, took 4.1 ms of processor time for one check of 16 KB on 24 December 2026, where
// the guard of main took 1.2 ms.
test('a check of a 16k run of dotted words, hyphens or letters reads it once', () => {
  const chinese = '快速的棕色狐狸用清楚的文字解释产品线和它的选项详见目录或者写信给我们谢谢，';
  const units = ['a.', 'ab.', 'a-', 'a.io.', '//a.', '_a.b', '. a', `${'x'.repeat(62)}.`, chinese, 'README.md '];
  for (const unit of units) {
    const time = checkTime(unit.repeat(Math.ceil(16_000 / unit.length)).slice(0, 16_000));
    assert.ok(time < 20, `${unit.slice(0, 8)}: ${time.toFixed(2)} ms per check`);
  }
});

// Read without a bound on its labels, 16 KB of `ab.` streamed in pieces of 4 characters cost 2.8 s, since each
// piece read the run again from its start.
test('a 16 KB answer of dotted words or file names streamed in pieces of 4 characters is read once', () => {
  const files = 'Open README.md, then main.py:12 and lib.rs; version 1.2.3 of Node.js, e.g. the end.It was fine. ';
  for (const unit of ['ab.', 'a.', files]) {
    const answer = unit.repeat(Math.ceil(16_384 / unit.length)).slice(0, 16_384);
    const stream = createAnswerStream(() => SITE);
    const time = processorTime(() => {
      for (let at = 0; at < answer.length; at += 4) {
        stream.add(answer.slice(at, at + 4));
      }
    });
    assert.ok(time < 500, `${unit.slice(0, 8)}: ${time.toFixed(0)} ms for 16 KB`);
  }
});
