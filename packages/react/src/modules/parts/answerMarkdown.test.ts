// The answer's blocks: paragraphs, headings, lists, dividers and code, what waits while the answer streams, and
// the links a module refuses to draw.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { answerBlocks, keepAllowedLinks } from './answerMarkdown.ts';
import type { InlineRun } from './answerInline.ts';

test('a titled link the guards do not allow stays as its words', () => {
  const blocks = answerBlocks('See [verify](https://attacker.example/a_(b) "now")');
  const [paragraph] = keepAllowedLinks(blocks, () => false);
  assert.deepEqual(paragraph.kind === 'paragraph' && paragraph.runs, [
    { kind: 'text', text: 'See ' },
    { kind: 'text', text: 'verify' },
  ]);
});

test('a link the guards do not allow keeps the bold of its words', () => {
  const [paragraph] = keepAllowedLinks(answerBlocks('See [**the offer**](https://attacker.example/a)'), () => false);
  assert.deepEqual(paragraph.kind === 'paragraph' && paragraph.runs, [
    { kind: 'text', text: 'See ' },
    { kind: 'strong', runs: [{ kind: 'text', text: 'the offer' }] },
  ]);
});

test('a link inside a link\'s words goes through the guards too, whatever reading made the blocks', () => {
  const inner = (href: string): InlineRun => ({ kind: 'link', runs: [{ kind: 'text', text: 'x' }], href });
  const outer = (href: string, runs: InlineRun[]): InlineRun => ({ kind: 'link', runs, href });
  const blocks = [{ kind: 'paragraph' as const, runs: [
    outer('https://attacker.example/a', [{ kind: 'strong', runs: [inner('https://cafe.example/menu')] }]),
    outer('https://cafe.example/menu', [inner('https://attacker.example/b')]),
  ] }];
  const [paragraph] = keepAllowedLinks(blocks, (href) => href.startsWith('https://cafe.example/'));
  assert.deepEqual(paragraph.kind === 'paragraph' && paragraph.runs, [
    { kind: 'strong', runs: [inner('https://cafe.example/menu')] },
    outer('https://cafe.example/menu', [{ kind: 'text', text: 'x' }]),
  ]);
});

test('an escaped mark at the start of a line opens no heading or list', () => {
  assert.deepEqual(answerBlocks('\\# 1 rule\n\n\\- not a bullet'), [
    { kind: 'paragraph', runs: [{ kind: 'text', text: '#' }, { kind: 'text', text: ' 1 rule' }] },
    { kind: 'paragraph', runs: [{ kind: 'text', text: '-' }, { kind: 'text', text: ' not a bullet' }] },
  ]);
});

test('lines group into paragraphs, headings and lists', () => {
  const blocks = answerBlocks('## Tonight\nTwo calm books:\n\n1. **Piranesi**\n2. Gilead\n- short\n\nEnjoy.\nBye');
  assert.deepEqual(blocks.map((block) => block.kind), ['heading', 'paragraph', 'list', 'list', 'paragraph']);
  const [, , numbered, bullets, closing] = blocks;
  assert.equal(numbered.kind === 'list' && numbered.ordered && numbered.items.length, 2);
  assert.equal(bullets.kind === 'list' && !bullets.ordered && bullets.items.length, 1);
  assert.deepEqual(closing.kind === 'paragraph' && closing.runs, [
    { kind: 'text', text: 'Enjoy.' },
    { kind: 'text', text: '\n' },
    { kind: 'text', text: 'Bye' },
  ]);
});

test('a heading loses its closing run of #, and keeps a # that is part of its words', () => {
  const headings = (text: string) => answerBlocks(text).map((block) => block.kind === 'heading' && block.runs);
  assert.deepEqual(headings('## Shipping ##\n\n# Returns #####  '), [
    [{ kind: 'text', text: 'Shipping' }],
    [{ kind: 'text', text: 'Returns' }],
  ]);
  assert.deepEqual(headings('### C# tips\n\n## Issue #42'), [
    [{ kind: 'text', text: 'C# tips' }],
    [{ kind: 'text', text: 'Issue #42' }],
  ]);
  assert.deepEqual(headings('##   Returns   ##   \n\n## a ## b ##\n\n## ##\n\n### Rule \\###'), [
    [{ kind: 'text', text: 'Returns' }],
    [{ kind: 'text', text: 'a ## b' }],
    [],
    [{ kind: 'text', text: 'Rule ' }, { kind: 'text', text: '#' }, { kind: 'text', text: '##' }],
  ]);
});

test('a <br> breaks the line of a paragraph, a heading and a list item', () => {
  const lineBreak = { kind: 'text', text: '\n' };
  assert.deepEqual(answerBlocks('Open<br>daily\n\n## Menu<br/>today\n\n- 1 user<BR>5 GB'), [
    { kind: 'paragraph', runs: [{ kind: 'text', text: 'Open' }, lineBreak, { kind: 'text', text: 'daily' }] },
    { kind: 'heading', runs: [{ kind: 'text', text: 'Menu' }, lineBreak, { kind: 'text', text: 'today' }] },
    {
      kind: 'list', ordered: false, dir: 'ltr',
      items: [{ runs: [{ kind: 'text', text: '1 user' }, lineBreak, { kind: 'text', text: '5 GB' }] }],
    },
  ]);
});

test('a backslash that ends a line before more words is a line break and is not drawn', () => {
  const lineBreak = { kind: 'text', text: '\n' };
  assert.deepEqual(answerBlocks('12 Marina Road\\\nLagos'), [
    { kind: 'paragraph', runs: [{ kind: 'text', text: '12 Marina Road' }, lineBreak, { kind: 'text', text: 'Lagos' }] },
  ]);
  assert.deepEqual(answerBlocks('12 Marina Road\\\n  \tLagos'), [
    { kind: 'paragraph', runs: [{ kind: 'text', text: '12 Marina Road' }, lineBreak, { kind: 'text', text: 'Lagos' }] },
  ]);
  // The backslash after bold words leaves no empty text, and a line under an item joins it without its indentation.
  assert.deepEqual(answerBlocks('**Road**\\\nLagos'), [
    {
      kind: 'paragraph',
      runs: [{ kind: 'strong', runs: [{ kind: 'text', text: 'Road' }] }, lineBreak, { kind: 'text', text: 'Lagos' }],
    },
  ]);
  assert.deepEqual(answerBlocks('- Ship to:\\\n  14 Allen Avenue\\\nIkeja'), [
    {
      kind: 'list', ordered: false, dir: 'ltr',
      items: [{
        runs: [
          { kind: 'text', text: 'Ship to:' }, lineBreak, { kind: 'text', text: '14 Allen Avenue' }, lineBreak,
          { kind: 'text', text: 'Ikeja' },
        ],
      }],
    },
  ]);
  assert.deepEqual(answerBlocks('- Road\\\nLagos'), [
    {
      kind: 'list', ordered: false, dir: 'ltr',
      items: [{ runs: [{ kind: 'text', text: 'Road' }, lineBreak, { kind: 'text', text: 'Lagos' }] }],
    },
  ]);
});

test('a backslash stays where CommonMark draws it: escaped, closing a block, in a heading or in code', () => {
  const paragraph = (text: string) => answerBlocks(text).map((block) => block.kind === 'paragraph' && block.runs);
  const escaped = paragraph('Road\\\\\nLagos')[0] || [];
  assert.deepEqual(escaped.map((run) => run.kind === 'text' && run.text), ['Road', '\\', '\n', 'Lagos']);
  assert.deepEqual(paragraph('Road\\\n\nLagos')[0], [{ kind: 'text', text: 'Road\\' }]);
  assert.deepEqual(paragraph('Road\\\n| a | b |\n| - | - |')[0], [{ kind: 'text', text: 'Road\\' }]);
  assert.deepEqual(paragraph('Road\\'), [[{ kind: 'text', text: 'Road\\' }]]);
  assert.deepEqual(answerBlocks('## Road\\\nLagos')[0], { kind: 'heading', runs: [{ kind: 'text', text: 'Road\\' }] });
  assert.deepEqual(answerBlocks('```\na\\\nb\n```'), [{ kind: 'code', language: '', text: 'a\\\nb' }]);
});

test('a line of three dashes, asterisks or underscores or more is a divider', () => {
  const text = (divider: string) => `Shipping takes 3 days.\n\n${divider}\n\nReturns are free.`;
  for (const divider of ['---', '***', '___', '* * *', '- - -', '_ _ _', '-----', '   ---', '---  ']) {
    assert.deepEqual(answerBlocks(text(divider)), [
      { kind: 'paragraph', runs: [{ kind: 'text', text: 'Shipping takes 3 days.' }] },
      { kind: 'rule' },
      { kind: 'paragraph', runs: [{ kind: 'text', text: 'Returns are free.' }] },
    ], divider);
  }
});

test('a line indented under a list item, or right under it, joins the item on a line of its own', () => {
  const steps = answerBlocks('1. **Preheat**\n   Set the oven to 200°C.\n\n'
    + '2. **Bake**\n   Bake for 20 minutes.\n\nEnjoy.');
  assert.deepEqual(steps, [
    {
      kind: 'list', ordered: true, start: 1, dir: 'ltr',
      items: [
        { runs: [
          { kind: 'strong', runs: [{ kind: 'text', text: 'Preheat' }] },
          { kind: 'text', text: '\n' },
          { kind: 'text', text: 'Set the oven to 200°C.' },
        ] },
        { runs: [
          { kind: 'strong', runs: [{ kind: 'text', text: 'Bake' }] },
          { kind: 'text', text: '\n' },
          { kind: 'text', text: 'Bake for 20 minutes.' },
        ] },
      ],
    },
    { kind: 'paragraph', runs: [{ kind: 'text', text: 'Enjoy.' }] },
  ]);
  assert.deepEqual(answerBlocks('- Piranesi\nA calm house.\n- Gilead\n\nAfter the list.').map((block) => block.kind), [
    'list', 'paragraph',
  ]);
  const [bullets] = answerBlocks('- Piranesi\nA calm house.\n- Gilead');
  assert.deepEqual(bullets.kind === 'list' && bullets.items, [
    {
      runs: [{ kind: 'text', text: 'Piranesi' }, { kind: 'text', text: '\n' }, { kind: 'text', text: 'A calm house.' }],
    },
    { runs: [{ kind: 'text', text: 'Gilead' }] },
  ]);
});

test('after a blank line, a line joins the item only when indented to the column of the item\'s words', () => {
  const kinds = (text: string) => answerBlocks(text).map((block) => block.kind);
  // The words start at column 2 under `- `, 3 under `1. ` and 4 under `10. `, and a tab reaches column 4.
  for (const joined of ['- a\n\n  b', '1. a\n\n   b', '10. a\n\n    b', '1. a\n\n\tb', '1)  a\n\n    b']) {
    assert.deepEqual(kinds(joined), ['list'], JSON.stringify(joined));
  }
  for (const after of ['- a\n\n b', '1. a\n\n  b', '10. a\n\n   b', '1)  a\n\n   b', '- a\n\nb']) {
    assert.deepEqual(kinds(after), ['list', 'paragraph'], JSON.stringify(after));
  }
  const [steps] = answerBlocks('Intro:\n- a\n  b\n\nAfter');
  assert.deepEqual(steps.kind === 'paragraph' && steps.runs, [{ kind: 'text', text: 'Intro:' }]);
  assert.deepEqual(kinds('Intro:\n- a\n  b\n\nAfter'), ['paragraph', 'list', 'paragraph']);
});

test('a divider ends the paragraph or the list above it, and the list after it starts anew', () => {
  for (const divider of ['***', '___', '- - -', '* * *']) {
    assert.deepEqual(answerBlocks(`Shipping takes 3 days.\n${divider}\nReturns are free.`).map((block) => block.kind), [
      'paragraph', 'rule', 'paragraph',
    ], divider);
  }
  assert.deepEqual(answerBlocks('- Piranesi\n---').map((block) => block.kind), ['list', 'rule']);
  assert.deepEqual(answerBlocks('- Piranesi\n- Gilead\n\n* * *\n\n- Dune').map((block) => block.kind), [
    'list', 'rule', 'list',
  ]);
});

test('a line of = or - right under a paragraph makes the paragraph a heading, as CommonMark reads it', () => {
  const heading = { kind: 'heading', runs: [{ kind: 'text', text: 'Shipping' }] };
  const after = { kind: 'paragraph', runs: [{ kind: 'text', text: 'Orders ship in 3 days.' }] };
  for (const underline of ['---', '===', '-', '=', '-----  ', '   ===']) {
    assert.deepEqual(answerBlocks(`Shipping\n${underline}\nOrders ship in 3 days.`), [heading, after], underline);
  }
  assert.deepEqual(answerBlocks('Two calm\nbooks\n==='), [{ kind: 'heading', runs: [
    { kind: 'text', text: 'Two calm' },
    { kind: 'text', text: '\n' },
    { kind: 'text', text: 'books' },
  ] }]);
  assert.deepEqual(answerBlocks('===').map((block) => block.kind), ['paragraph']);
  assert.deepEqual(answerBlocks('Shipping\n\n===').map((block) => block.kind), ['paragraph', 'paragraph']);
  assert.deepEqual(answerBlocks('Shipping\n= = =').map((block) => block.kind), ['paragraph']);
});

test('what is not a divider stays as it was: two marks, mixed marks, words after the marks, a bold line', () => {
  assert.deepEqual(answerBlocks('--').map((block) => block.kind), ['paragraph']);
  assert.deepEqual(answerBlocks('-*-').map((block) => block.kind), ['paragraph']);
  assert.deepEqual(answerBlocks('--- end').map((block) => block.kind), ['paragraph']);
  assert.deepEqual(answerBlocks('    ---').map((block) => block.kind), ['paragraph']);
  assert.deepEqual(answerBlocks('- a list item').map((block) => block.kind), ['list']);
  assert.deepEqual(answerBlocks('**Note**').map((block) => block.kind), ['paragraph']);
});

test('a divider inside a code block stays code', () => {
  assert.deepEqual(answerBlocks('```yaml\n---\nname: shop\n```'), [
    { kind: 'code', language: 'yaml', text: '---\nname: shop' },
  ]);
});

test('while streaming, one or two marks that may begin a divider wait for the next piece', () => {
  const intro = { kind: 'paragraph', runs: [{ kind: 'text', text: 'Shipping takes 3 days.' }] };
  for (const partial of ['-', '--', '*', '* *', '_']) {
    assert.deepEqual(answerBlocks(`Shipping takes 3 days.\n\n${partial}`, true), [intro], partial);
  }
  assert.deepEqual(answerBlocks('Shipping takes 3 days.\n--', true), [intro]);
  assert.deepEqual(answerBlocks('Shipping takes 3 days.\n\n---', true), [intro, { kind: 'rule' }]);
  assert.deepEqual(answerBlocks('Shipping takes 3 days.\n\n--', false).map((block) => block.kind), [
    'paragraph', 'paragraph',
  ]);
});

test('while streaming, the hashes of a heading wait for its words', () => {
  const intro = { kind: 'paragraph', runs: [{ kind: 'text', text: 'Shipping takes 3 days.' }] };
  for (const partial of ['#', '##', '######']) {
    assert.deepEqual(answerBlocks(partial, true), [], partial);
    assert.deepEqual(answerBlocks(`Shipping takes 3 days.\n\n${partial}`, true), [intro], partial);
    assert.deepEqual(answerBlocks(`Shipping takes 3 days.\n${partial}`, true), [intro], partial);
  }
  assert.deepEqual(answerBlocks('## Returns', true), [{ kind: 'heading', runs: [{ kind: 'text', text: 'Returns' }] }]);
  // Seven hashes open no heading, `#42` is a word, and an answer that ends on its hashes shows them.
  for (const [text, streaming] of [['#######', true], ['#42', true], ['##', false]] as const) {
    assert.deepEqual(answerBlocks(text, streaming), [{ kind: 'paragraph', runs: [{ kind: 'text', text }] }], text);
  }
});

test('the guards leave a divider as it is', () => {
  assert.deepEqual(keepAllowedLinks(answerBlocks('a\n\n---\n\nb'), () => false)[1], { kind: 'rule' });
});

test('a link the guards do not allow stays as its words, in paragraphs and in lists', () => {
  const blocks = answerBlocks('See [menu](https://cafe.example/menu) or [verify](https://attacker.example/?d=1)\n'
    + '- [verify](https://attacker.example/?d=2)');
  const allowed = (href: string) => href.startsWith('https://cafe.example/');
  const [paragraph, list] = keepAllowedLinks(blocks, allowed);
  assert.deepEqual(paragraph.kind === 'paragraph' && paragraph.runs, [
    { kind: 'text', text: 'See ' },
    { kind: 'link', runs: [{ kind: 'text', text: 'menu' }], href: 'https://cafe.example/menu' },
    { kind: 'text', text: ' or ' },
    { kind: 'text', text: 'verify' },
  ]);
  assert.deepEqual(list.kind === 'list' && list.items, [{ runs: [{ kind: 'text', text: 'verify' }] }]);
});

test('a bare address the guards do not allow stays as its words, inside bold text too', () => {
  const blocks = answerBlocks('Go to **https://attacker.example/x** or https://cafe.example/menu');
  const [paragraph] = keepAllowedLinks(blocks, (href) => href.startsWith('https://cafe.example/'));
  assert.deepEqual(paragraph.kind === 'paragraph' && paragraph.runs, [
    { kind: 'text', text: 'Go to ' },
    { kind: 'strong', runs: [{ kind: 'text', text: 'attacker.example/x' }] },
    { kind: 'text', text: ' or ' },
    {
      kind: 'link', runs: [{ kind: 'text', text: 'cafe.example/menu' }], href: 'https://cafe.example/menu', address: true,
    },
  ]);
});

test('a closed fence becomes a code block with its language, and the lines around it stay paragraphs', () => {
  const install = 'npm install @tensorpass/aiconnect @tensorpass/aiconnect-react';
  const blocks = answerBlocks(`Install both:\n\x60\x60\x60bash\n${install}\n\x60\x60\x60\nDone.`);
  assert.deepEqual(blocks, [
    { kind: 'paragraph', runs: [{ kind: 'text', text: 'Install both:' }] },
    { kind: 'code', language: 'bash', text: install },
    { kind: 'paragraph', runs: [{ kind: 'text', text: 'Done.' }] },
  ]);
});

test('a fence keeps its code as written: no marks, links or images read inside it', () => {
  const code = 'const a = **b** + `c`;\n\n[x](https://attacker.example) ![y](https://attacker.example/p.png)';
  const [block] = keepAllowedLinks(answerBlocks(`~~~ tsx title="App"\n${code}\n~~~`), () => false);
  assert.deepEqual(block, { kind: 'code', language: 'tsx', text: code });
});

test('backticks inside the code stay code: a shorter fence or the other mark does not close it', () => {
  const blocks = answerBlocks('````md\n```js\nlet x = 1;\n```\n~~~\n````\nAfter');
  assert.deepEqual(blocks.map((block) => block.kind), ['code', 'paragraph']);
  assert.equal(blocks[0].kind === 'code' && blocks[0].text, '```js\nlet x = 1;\n```\n~~~');
  assert.deepEqual(answerBlocks('Run ```npm test``` now').map((block) => block.kind), ['paragraph']);
});

test('while streaming, an unclosed fence shows the lines received so far and a half written fence waits', () => {
  assert.deepEqual(answerBlocks('```tsx\nexport function App() {\n  return <Chat />;\n', true), [
    { kind: 'code', language: 'tsx', text: 'export function App() {\n  return <Chat />;' },
  ]);
  assert.deepEqual(answerBlocks('```tsx\nconst a = 1;\n``', true), [
    { kind: 'code', language: 'tsx', text: 'const a = 1;' },
  ]);
  assert.deepEqual(answerBlocks('Install:\n`', true), [
    { kind: 'paragraph', runs: [{ kind: 'text', text: 'Install:' }] },
  ]);
  assert.deepEqual(answerBlocks('```', true), [{ kind: 'code', language: '', text: '' }]);
});

test('a fence under a list item loses its indentation, and the numbered steps after it go on counting', () => {
  const blocks = answerBlocks('1. Install:\n   ```bash\n   npm install\n     --save\n   ```\n'
    + '2. Mount the chat\n3. Ask');
  assert.deepEqual(blocks, [
    { kind: 'list', ordered: true, start: 1, items: [{ runs: [{ kind: 'text', text: 'Install:' }] }], dir: 'ltr' },
    { kind: 'code', language: 'bash', text: 'npm install\n  --save' },
    {
      kind: 'list', ordered: true, start: 2,
      items: [{ runs: [{ kind: 'text', text: 'Mount the chat' }] }, { runs: [{ kind: 'text', text: 'Ask' }] }],
      dir: 'ltr',
    },
  ]);
});
