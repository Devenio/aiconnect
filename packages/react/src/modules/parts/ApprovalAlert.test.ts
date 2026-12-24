// The alert of a call that waits for the visitor: it names the action as the card does, at the approval's step and at
// the factor's, and stays empty for a call that runs, a settled one, a card the answer no longer waits for and a card
// an earlier answer left open.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { transformSync } from 'esbuild';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ChatTurn, ToolActivity } from '../../useAiChat.ts';

registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) {
      return nextLoad(url, context);
    }
    const source = readFileSync(fileURLToPath(url), 'utf8');
    const { code } = transformSync(source, { loader: 'tsx', jsx: 'automatic', format: 'esm' });
    return { format: 'module', source: code, shortCircuit: true };
  },
});

const { PartsProvider } = await import('../../parts.ts');
const { ApprovalAlert } = await import('./ApprovalAlert.tsx');

const CALL = { id: 'o1', name: 'place_order', arguments: { title: 'Piranesi' } };
const decide = () => undefined;
const WAITING: Partial<ToolActivity> = { approval: { status: 'pending' }, decide };

const turn = (...tools: Partial<ToolActivity>[]): ChatTurn => ({
  question: 'Order Piranesi', answer: '', tools: tools.map((tool) => ({ call: CALL, result: null, ...tool })),
});

function said(turns: ChatTurn[], { busy = true, labels }: { busy?: boolean; labels?: Record<string, string> } = {}) {
  const html = renderToStaticMarkup(createElement(PartsProvider, {
    children: createElement(ApprovalAlert, { chat: { busy, turns }, labels }),
  }));
  assert.match(html, /<div class="aic-visually-hidden" aria-live="assertive" aria-atomic="true">/);
  return html.replaceAll(/<[^>]*>/g, '');
}

test('a call that waits is said with the name its card shows', () => {
  assert.equal(said([turn(WAITING)], { labels: { place_order: 'Order a book' } }), 'Approve this action? Order a book');
  assert.equal(said([turn(WAITING)]), 'Approve this action? place_order');
  assert.equal(said([turn({ ...WAITING, visible: false })]), 'Approve this action? This action');
});

test('a call at the step of the second factor asks for the factor', () => {
  assert.equal(said([turn({ approval: { status: 'pending', step: 'verify', factor: 'passkey' }, decide })]),
    'Confirm this action with your second factor place_order');
});

test('a call that runs or is settled says nothing', () => {
  assert.equal(said([turn()]), '');
  assert.equal(said([turn({})]), '');
  assert.equal(said([turn({ approval: { status: 'approved' } }, { approval: { status: 'declined' } })]), '');
});

test('a card nobody waits for any more says nothing', () => {
  assert.equal(said([turn(WAITING)], { busy: false }), '');
  assert.equal(said([turn({ approval: { status: 'pending', checking: true } })]), '');
  assert.equal(said([turn(WAITING), turn()]), '');
});
