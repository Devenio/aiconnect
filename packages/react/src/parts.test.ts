// The public entry of the conversation parts, read from its sources: Node runs the .ts files as they are,
// and the hook below compiles the JSX of the .tsx ones with esbuild. The hook also keeps the address of
// every module the entry loads, which the last test reads.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { transformSync } from 'esbuild';
import { createElement } from 'react';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { AiConnect } from '@tensorpass/aiconnect';
import { INTERRUPTED_RESULT } from './interruptedCalls.ts';
import { builtInModuleMessages } from './moduleMessages.ts';
import type { PartsProviderProps } from './parts.ts';
import type { Locale } from './pickerMessages.ts';
import type { ChatTurn, ToolActivity } from './useAiChat.ts';

const loaded: string[] = [];

registerHooks({
  load(url, context, nextLoad) {
    loaded.push(url);
    if (!url.endsWith('.tsx')) {
      return nextLoad(url, context);
    }
    const source = readFileSync(fileURLToPath(url), 'utf8');
    const { code } = transformSync(source, { loader: 'tsx', jsx: 'automatic', format: 'esm' });
    return { format: 'module', source: code, shortCircuit: true };
  },
});

const parts = await import('./parts.ts');
const loadedByParts = [...loaded];
const { AiConnectProvider } = await import('./AiConnectProvider.tsx');

const NO_ACTION = () => undefined;
const NO_LINKS = () => false;

// A question box, then a turn that is still thinking and that the visitor stopped.
function conversation(busy: boolean): ReactNode[] {
  const turn: ChatTurn = { question: 'Which book next?', answer: '', tools: [] };
  return [
    createElement(parts.Composer, {
      key: 'composer', busy, placeholder: 'Ask', onSend: NO_ACTION, onStop: NO_ACTION, fieldRef: { current: null },
    }),
    createElement(parts.TurnBody, {
      key: 'turn', turn, live: true, stopped: true, view: {}, linkAllowed: NO_LINKS, attachments: [],
    }),
  ];
}

function hostPage(props: Omit<PartsProviderProps, 'children'>, busy = false): string {
  return renderToStaticMarkup(createElement(parts.PartsProvider, { ...props, children: conversation(busy) }));
}

test('PartsProvider gives the question box and a turn the words of the language, with no client', () => {
  for (const locale of ['en', 'he'] as const) {
    const copy = builtInModuleMessages[locale];
    const page = hostPage({ locale });
    assert.ok(page.includes(`aria-label="${copy.send}"`), page);
    assert.ok(page.includes(copy.thinking) && page.includes(copy.stopped), page);
    assert.ok(hostPage({ locale }, true).includes(copy.stop));
  }
  assert.match(hostPage({ locale: 'en' }), /^<div class="aic-module aic-parts" dir="ltr">.*aria-label="Send"/);
  assert.match(hostPage({ locale: 'he' }), /^<div class="aic-module aic-parts" dir="rtl">/);
  // Rendered on the server, the box is a computer's, whose Enter sends, so a keyboard labels the key Send. A touch
  // screen's keyboard names it a new line once the page runs in its browser (returnKey.e2e.ts).
  assert.match(hostPage({ locale: 'en' }), /<textarea[^>]* enterkeyhint="send"/i);
  assert.notEqual(builtInModuleMessages.he.send, builtInModuleMessages.en.send);
});

test('PartsProvider answers in English without a language, and a host\'s word replaces the built in one', () => {
  const page = hostPage({ moduleMessages: { send: 'Go' }, className: 'wallet-chat' });
  assert.match(page, /^<div class="aic-module aic-parts wallet-chat" dir="ltr">/);
  assert.ok(page.includes('aria-label="Go"') && page.includes('Thinking'), page);
});

test('AiConnectProvider gives the parts the same words, so the modules draw them as before', () => {
  // The provider reads the client's state and listens to it, which is all this client has.
  const client = { state: { status: 'checking' }, subscribe: () => NO_ACTION } as unknown as AiConnect;
  const page = renderToStaticMarkup(
    createElement(AiConnectProvider, { client, locale: 'he', children: conversation(false) }),
  );
  assert.ok(page.includes(`aria-label="${builtInModuleMessages.he.send}"`), page);
  assert.ok(page.includes(builtInModuleMessages.he.thinking), page);
});

test('both providers draw a regional tag in its language, and a code they do not ship in English', (t) => {
  const error = t.mock.method(console, 'error', () => undefined);
  const client = { state: { status: 'checking' }, subscribe: () => NO_ACTION } as unknown as AiConnect;
  const tags = { 'ar-EG': 'ar', 'he-IL': 'he', 'zh-TW': 'zh' } as const;
  for (const [code, language] of Object.entries(tags)) {
    const locale = code as Locale;
    const { dir, send } = builtInModuleMessages[language];
    assert.match(hostPage({ locale }), new RegExp(`^<div class="aic-module aic-parts" dir="${dir}">`), code);
    const provider = createElement(AiConnectProvider, { client, locale, children: conversation(false) });
    const page = renderToStaticMarkup(provider);
    assert.ok(page.includes(`aria-label="${send}"`), page);
  }
  assert.equal(error.mock.callCount(), 0);
  const locale = 'xx' as Locale;
  assert.match(hostPage({ locale }), /^<div class="aic-module aic-parts" dir="ltr">.*aria-label="Send"/);
  const provider = createElement(AiConnectProvider, { client, locale, children: conversation(false) });
  assert.ok(renderToStaticMarkup(provider).includes('aria-label="Send"'));
  assert.equal(error.mock.callCount(), 2);
});

test('a list takes the direction of the text above it, so its numbers stay in one column', () => {
  const draw = (text: string) => renderToStaticMarkup(createElement(parts.PartsProvider, {
    locale: 'he',
    children: createElement(parts.AnswerText, { text, streaming: false, linkAllowed: NO_LINKS }),
  }));
  const hebrew = draw('ספרים שקטים:\n\n1. Piranesi\n2. פירנזי');
  assert.match(hebrew, /^<div class="aic-module aic-parts" dir="rtl">/);
  assert.match(hebrew, /<ol dir="rtl" start="1"><li><bdi>Piranesi<\/bdi><\/li><li><bdi>פירנזי<\/bdi><\/li><\/ol>/);
  assert.match(draw('ספרים:\n- Piranesi\n- Gilead'), /<ul dir="rtl"><li><bdi>Piranesi<\/bdi><\/li>/);
  const english = draw('Three calm reads:\n\n1. פירנזי\n2. Gilead');
  assert.match(english, /<ol dir="ltr" start="1"><li><bdi>פירנזי<\/bdi><\/li><li><bdi>Gilead<\/bdi><\/li><\/ol>/);
  // With no text above it, a list takes the direction of its first letter.
  assert.match(draw('1. Piranesi\n2. פירנזי'), /<ol dir="ltr" start="1">/);
  assert.match(draw('- 42\n- שקט'), /<ul dir="rtl">/);
});

test('a tool still working when the visitor stopped the answer shows as stopped, not running', () => {
  const call = { id: 'c1', name: 'search', arguments: { query: 'calm reads' } };
  const turn: ChatTurn = { question: 'Which book next?', answer: '', tools: [{ call, result: null }] };
  const draw = (live: boolean) => renderToStaticMarkup(createElement(parts.PartsProvider, {
    locale: 'en',
    children: createElement(parts.TurnBody, {
      turn, live, stopped: !live, view: {}, linkAllowed: NO_LINKS, attachments: [],
    }),
  }));
  const { toolRunning, toolStopped } = builtInModuleMessages.en;
  const stopped = draw(false);
  assert.ok(stopped.includes('data-status="stopped"') && stopped.includes(toolStopped), stopped);
  assert.ok(!stopped.includes('data-status="running"'), stopped);
  const live = draw(true);
  assert.ok(live.includes('data-status="running"') && live.includes(toolRunning), live);
  const hostList = renderToStaticMarkup(createElement(parts.PartsProvider, {
    locale: 'en', children: createElement(parts.ToolActivityList, { tools: turn.tools }),
  }));
  assert.ok(hostList.includes('data-status="running"'), hostList);
});

test('a long tool argument is cut by characters, so an emoji at the cut stays whole', () => {
  const draw = (query: string) => renderToStaticMarkup(createElement(parts.PartsProvider, {
    locale: 'en', children: createElement(parts.ToolActivityList, {
      tools: [{ call: { id: 'c1', name: 'search', arguments: { query } }, result: null }],
    }),
  }));
  // `query ` and 52 letters put the emoji across the cut in UTF-16 units.
  const cut = draw(`${'a'.repeat(52)}🎉🎉🎉 gifts`);
  const args = /<span class="aic-tool-args">([^<]*)<\/span>/.exec(cut)?.[1] ?? '';
  assert.equal(args, `query ${'a'.repeat(52)}🎉…`, cut);
  assert.ok(!/[\ud800-\udbff](?![\udc00-\udfff])/.test(args), args);
  // `query ` and 54 emoji make 60 characters, which fit, and one emoji more is cut to 59 and the ellipsis.
  assert.ok(draw('🎉'.repeat(54)).includes(`>query ${'🎉'.repeat(54)}</span>`));
  for (const count of [55, 60, 5000]) {
    assert.ok(draw('🎉'.repeat(count)).includes(`>query ${'🎉'.repeat(53)}…</span>`), `${count} emoji`);
  }
  const short = draw('calm reads 📚');
  assert.ok(short.includes('<span class="aic-tool-args">query calm reads 📚</span>'), short);
});

test('a call whose outcome is unknown shows as stopped, and only a call that failed says so', () => {
  const call = { id: 'o1', name: 'place_order', arguments: { title: 'Piranesi' } };
  const draw = (result: string) => renderToStaticMarkup(createElement(parts.PartsProvider, {
    locale: 'en', children: createElement(parts.ToolActivityList, { tools: [{ call, result }] }),
  }));
  const { toolFailed, toolStopped } = builtInModuleMessages.en;
  const unknown = draw(INTERRUPTED_RESULT);
  assert.ok(unknown.includes('data-status="stopped"') && unknown.includes(toolStopped), unknown);
  assert.ok(!unknown.includes(toolFailed), unknown);
  const failed = draw('Tool error: Give a title');
  assert.ok(failed.includes('data-status="failed"') && failed.includes(toolFailed), failed);
});

test('an approved action whose outcome is unknown says so in sight, in each language', () => {
  const call = { id: 'o1', name: 'place_order', arguments: { title: 'Piranesi' } };
  const approval = { status: 'approved' } as const;
  for (const [locale, { toolStopped, approvalApproved }] of Object.entries(builtInModuleMessages)) {
    const draw = (activity: Partial<ToolActivity>, live = false) => renderToStaticMarkup(
      createElement(parts.PartsProvider, {
        locale: locale as Locale,
        children: createElement(parts.ToolActivityList, { tools: [{ call, result: null, ...activity }], live }),
      }),
    );
    const inSight = `<span class="aic-tool-approved">${toolStopped}</span>`;
    const lost = draw({ approval, result: INTERRUPTED_RESULT });
    assert.ok(lost.includes(inSight) && !lost.includes(approvalApproved), locale);
    assert.ok(draw({ approval }).includes(inSight), locale);
    assert.ok(!draw({ approval }, true).includes(toolStopped), locale);
    assert.ok(!draw({ approval, result: 'Order 1042 placed' }).includes(toolStopped), locale);
    assert.ok(!draw({ result: INTERRUPTED_RESULT }).includes(inSight), locale);
  }
});

test('a divider in the answer is drawn as a line, with the caret after it while the answer streams', () => {
  const text = 'Shipping takes 3 days.\n\n---\n\nReturns are free.\n\n* * *';
  const draw = (streaming: boolean) => renderToStaticMarkup(createElement(parts.PartsProvider, {
    children: createElement(parts.AnswerText, { text, streaming, linkAllowed: NO_LINKS }),
  }));
  assert.match(draw(false), /<p>Shipping takes 3 days\.<\/p><hr\/><p>Returns are free\.<\/p><hr\/><\/div>/);
  assert.doesNotMatch(draw(false), /---|\* \*|<ul>/);
  assert.match(draw(true), /<hr\/><span class="aic-caret" aria-hidden="true"><\/span><\/div>/);
});

test('a link drawn in the answer shows its bold and code, not their marks', () => {
  const text = 'Read [**Piranesi**](https://example.com/p) or [\x60npm i\x60](https://example.com/n).';
  const page = renderToStaticMarkup(createElement(parts.PartsProvider, {
    children: createElement(parts.AnswerText, { text, streaming: false, linkAllowed: () => true }),
  }));
  assert.match(page, /<a href="https:\/\/example\.com\/p"[^>]*><strong>Piranesi<\/strong><\/a>/);
  assert.match(page, /<a href="https:\/\/example\.com\/n"[^>]*><code>npm i<\/code><\/a>/);
  assert.doesNotMatch(page, /\*\*|\x60/);
});

test('the entry exports the parts a host draws, and nothing else at run time', () => {
  assert.deepEqual(Object.keys(parts).sort(), [
    'AnswerText', 'ApprovalCard', 'AttachButton', 'AttachmentChip', 'Composer', 'ComposerAttachments', 'DropZone',
    'Lightbox', 'PartsProvider', 'QuestionAttachments', 'ToolActivityList', 'TurnBody', 'useAttachments',
  ]);
});

test('the entry loads none of the modules that need a client', () => {
  const needsClient = ['/AiConnectProvider.tsx', '/useAiChat.ts', '/ConnectModal.tsx', '/useModuleChat.ts'];
  const found = loadedByParts.filter((url) => needsClient.some((name) => url.endsWith(name)));
  assert.deepEqual(found, []);
  assert.ok(loadedByParts.some((url) => url.endsWith('/modules/parts/Composer.tsx')));
});

function drawAnswer(text: string, streaming: boolean, linkAllowed: (href: string) => boolean = NO_LINKS): string {
  return renderToStaticMarkup(createElement(parts.PartsProvider, {
    children: createElement(parts.AnswerText, { text, streaming, linkAllowed }),
  }));
}

test('a pipe table in the answer is drawn as a table in a frame that scrolls, with no marks left', () => {
  const page = drawAnswer('| Plan | Price |\n| :--- | ---: |\n| Free | **0** |\n| Team | 12 |', false);
  assert.match(page, /<div class="aic-table" tabindex="0"><table dir="ltr">/);
  assert.match(page, /<thead><tr><th scope="col" data-align="left"><span class="aic-cell-text" dir="auto">Plan<\/span><\/th>/);
  assert.match(page, /<th scope="col" data-align="right"><span class="aic-cell-text" dir="auto">Price<\/span><\/th><\/tr><\/thead>/);
  assert.match(page, /<td data-align="right"><span class="aic-cell-text" dir="auto"><strong>0<\/strong><\/span><\/td>/);
  assert.match(page, /<\/tbody><\/table><\/div>/);
  assert.doesNotMatch(page, /\||---|\*\*|aic-caret/);
});

test('while the answer streams, the caret sits in the cell being written, and half written marks wait', () => {
  const caret = '<span class="aic-caret" aria-hidden="true"></span>';
  const rows = drawAnswer('| A | B |\n|---|---|\n| 1 | 2', true);
  assert.ok(rows.includes(`<td><span class="aic-cell-text" dir="auto">2${caret}</span></td></tr></tbody>`), rows);
  assert.equal(rows.split('aic-caret').length - 1, 1);
  const header = drawAnswer('| A | B |\n|---|---|\n|', true);
  const lastHeader = `<th scope="col"><span class="aic-cell-text" dir="auto">B${caret}</span></th></tr></thead>`;
  assert.ok(header.includes(lastHeader), header);
  assert.doesNotMatch(header, /<tbody>/);
  const waiting = drawAnswer('| A | B |\n| ---', true);
  assert.doesNotMatch(waiting, /---|<table>|\|/);
  // The caret sits in the cell being written: `| Du` is the first cell of its row.
  const first = drawAnswer('| Name | Price |\n|---|---|\n| Du', true);
  assert.ok(first.includes(`<td><span class="aic-cell-text" dir="auto">Du${caret}</span></td><td>`), first);
  // A header row waits for its delimiter row instead of showing its pipes.
  assert.doesNotMatch(drawAnswer('| Name | Price |', true), /aic-answer|Name/);
  assert.doesNotMatch(drawAnswer('Plans:\n| Name | Price |', true), /Name|\|/);
});

test('a Hebrew table and a quotation of a list name their direction, and a Latin title keeps to its cell', () => {
  const page = drawAnswer('| ספר | מחיר |\n|---|---|\n| Piranesi | 12 |\n\n> - פריט\n> - עוד', false);
  assert.match(page, /<table dir="rtl">/);
  assert.match(page, /<td><span class="aic-cell-text" dir="auto">Piranesi<\/span><\/td>/);
  assert.match(page, /<blockquote dir="rtl"><ul dir="rtl"><li><bdi>פריט<\/bdi><\/li><li><bdi>עוד<\/bdi><\/li><\/ul>/);
  assert.doesNotMatch(drawAnswer('| 1 | 2 |\n|---|---|\n| 3 | 4 |', false), /<table dir=/);
});

test('a quotation in the answer is drawn as blockquote with its blocks, the caret after the last one', () => {
  const caret = '<span class="aic-caret" aria-hidden="true"></span>';
  const page = drawAnswer('> Returns are free.\n>\n> > Within 30 days.\n\nDone.', true);
  assert.match(page, /<blockquote dir="ltr"><p>Returns are free\.<\/p><blockquote dir="ltr"><p>Within 30 days\.<\/p><\/blockquote><\/blockquote>/);
  assert.ok(page.includes(`<p>Done.${caret}</p></div>`), page);
  assert.doesNotMatch(page, /&gt;/);
  assert.ok(drawAnswer('> Quoted', true).includes(`<blockquote dir="ltr"><p>Quoted${caret}</p></blockquote>`));
  assert.doesNotMatch(drawAnswer('Note:\n>', true), /blockquote|&gt;/);
});

test('the links of a table cell and of a quotation go through the conversation guards', () => {
  const source = '| Link |\n|---|\n| [menu](https://cafe.example/menu) [x](https://attacker.example/x) |\n\n'
    + '> [y](https://attacker.example/y)';
  const page = drawAnswer(source, false, (href) => href.startsWith('https://cafe.example/'));
  assert.match(page, /<a href="https:\/\/cafe\.example\/menu"[^>]*>menu<\/a> x<\/span>/);
  assert.match(page, /<blockquote dir="ltr"><p>y<\/p><\/blockquote>/);
  assert.doesNotMatch(page, /attacker\.example/);
});
