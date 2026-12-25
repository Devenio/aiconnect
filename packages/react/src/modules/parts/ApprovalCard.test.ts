// The approval card in a turn, drawn with the conversation parts in each built in language: a card that waits with
// its three buttons, disabled as they come in, one a site's rule asks for with two, the site's own details, each
// argument the call sends, null and an empty text included, a card the answer's Stop left open, a blocked call with
// its reason and "Allow anyway" once the answer ended, a declined call and an expired one, a call approved on its
// line, the card of a tool whose title is empty or holds only spaces, the factor's step with a passkey or a code, a
// call that waits for a second person and its outcome, the words of the card in the five languages, and when the
// thinking line shows.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { transformSync } from 'esbuild';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createApprovalMemory, createChatGuard } from '@tensorpass/aiconnect';
import { builtInApprovalMessages } from '../../approvalMessages.ts';
import type { ApprovalMessages } from '../../approvalMessages.ts';
import { runApproval } from '../../chatApproval.ts';
import type { Locale } from '../../pickerMessages.ts';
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

const parts = await import('../../parts.ts');

const CALL = { id: 'o1', name: 'place_order', arguments: { title: 'Piranesi', copies: 2 } };
const decide = () => undefined;

function drawn(activity: Partial<ToolActivity>, { live = true, locale = 'en' as Locale, details = false } = {}) {
  const turn: ChatTurn = { question: 'Order Piranesi', answer: '', tools: [{ call: CALL, result: null, ...activity }] };
  const view = {
    toolLabels: { place_order: 'Order a book' },
    ...(details
      ? { approvalDetails: () => createElement('p', { className: 'site-order' }, 'Piranesi, 2 copies') }
      : {}),
  };
  return renderToStaticMarkup(createElement(parts.PartsProvider, {
    locale,
    children: createElement(parts.TurnBody, { turn, live, stopped: false, view, linkAllowed: () => false,
      attachments: [] }),
  }));
}

// A turn drawn in English, with no label of the site.
const drawnTurn = (turn: ChatTurn, live = true) => renderToStaticMarkup(createElement(parts.PartsProvider, {
  children: createElement(parts.TurnBody, { turn, live, stopped: false, view: {}, linkAllowed: () => false,
    attachments: [] }),
}));

const buttons = (html: string) => [...html.matchAll(/<button[^>]*>([^<]*)<\/button>/g)].map((match) => match[1]);

test('a card that waits names the action, shows the arguments as fields and offers three answers', () => {
  const html = drawn({ approval: { status: 'pending', offersKind: true }, decide });
  assert.match(html, /Approve this action\? <span class="aic-approval-action">Order a book<\/span>/);
  assert.match(html, /<dt>title<\/dt><dd>Piranesi<\/dd><\/div><div><dt>copies<\/dt><dd>2<\/dd>/);
  assert.deepEqual(buttons(html), ['Approve', 'Decline', 'Always approve in this chat']);
  assert.ok(!html.includes('aic-thinking'), 'a card that waits holds no thinking line');
});

test('a card\'s buttons come in disabled, so a click meant for the card before answers nothing', () => {
  const html = drawn({ approval: { status: 'pending', offersKind: true }, decide });
  const disabled = [...html.matchAll(/<button[^>]*disabled=""[^>]*>([^<]*)<\/button>/g)].map((match) => match[1]);
  assert.deepEqual(disabled, ['Approve', 'Decline', 'Always approve in this chat']);
});

test('a card shows an argument that is null, an empty text or a text of spaces, as Approve sends it', () => {
  const call = { id: 'r1', name: 'refund_order', arguments: { order: 7, amount: null, note: '', reason: '  ' } };
  const html = drawn({ call, approval: { status: 'pending', offersKind: true }, decide });
  const fields = [...html.matchAll(/<dt>([^<]*)<\/dt><dd>([^<]*)<\/dd>/g)].map((match) => `${match[1]} ${match[2]}`);
  assert.deepEqual(fields, ['order 7', 'amount null', 'note &quot;&quot;', 'reason &quot;  &quot;']);
});

test('the thinking line shows unless a card that waits or the line of a running tool takes its place', () => {
  const thinks = (activity: Partial<ToolActivity>) => drawn(activity).includes('aic-thinking');
  const ticket = { id: 'c1', approver: 'Dana', expiresAt: 0 };
  assert.ok(thinks({ visible: false }), 'a tool the site hides runs without a line');
  assert.ok(thinks({ visible: false, approval: { status: 'approved' } }));
  assert.ok(thinks({ approval: { status: 'cosigning', ticket } }), 'the answer goes on while a second person decides');
  assert.ok(thinks({ approval: { status: 'pending' } }), 'a card Stop left unanswered waits for nothing');
  assert.ok(!thinks({ visible: false, approval: { status: 'pending' }, decide }));
  assert.ok(!thinks({ approval: { status: 'pending', checking: true } }), 'the second factor is being checked');
  assert.ok(!thinks({}));
});

test('a card a site\'s rule asks for offers no "always approve", and a site draws its own details', () => {
  const html = drawn({ approval: { status: 'pending', offersKind: false }, decide }, { details: true });
  assert.deepEqual(buttons(html), ['Approve', 'Decline']);
  assert.match(html, /<p class="site-order">Piranesi, 2 copies<\/p>/);
  assert.ok(!html.includes('<dl'));
});

test('a card for a call the model says changes data says its tool is labelled read only, with no "always approve"',
  () => {
    const html = drawn({ approval: { status: 'pending', offersKind: false, readOnlyClaim: true }, decide });
    assert.match(html, /This tool says it only reads, but this call would change data\./);
    assert.deepEqual(buttons(html), ['Approve', 'Decline']);
  });

test('a card shown after Auto switched to Ask says why', () => {
  const html = drawn({ approval: { status: 'pending', offersKind: true, fellBack: true }, decide });
  assert.match(html, /Too many actions were blocked\. This chat now asks you before each action\./);
});

test('a card the answer\'s Stop left open shows no buttons and says it was not answered', () => {
  const html = drawn({ approval: { status: 'pending', offersKind: true }, decide }, { live: false });
  assert.deepEqual(buttons(html), []);
  assert.match(html, /Not answered/);
});

test('a blocked call shows its reason, and "Allow anyway" once the answer ended', () => {
  const blocked = { approval: { status: 'blocked' as const, reason: 'You did not ask to order.' },
    allowAnyway: decide };
  const live = drawn(blocked);
  assert.match(live, /Action blocked <span class="aic-approval-action">Order a book<\/span>/);
  assert.match(live, /<p class="aic-approval-reason">You did not ask to order\.<\/p>/);
  assert.deepEqual(buttons(live), []);
  assert.deepEqual(buttons(drawn(blocked, { live: false })), ['Allow anyway']);
  assert.deepEqual(buttons(drawn(blocked, { live: false, locale: 'fr' })), ['Autoriser quand même']);
});

test('a declined call and an expired one keep a line, and an approved call says so on its tool line', () => {
  const declined = drawn({ approval: { status: 'declined' } }, { live: false });
  assert.match(declined, /Order a book<\/span> <span[^>]*>Declined/);
  assert.match(drawn({ approval: { status: 'expired' } }, { live: false }), /Not answered in time/);
  const approved = drawn({ approval: { status: 'approved' }, result: 'order 42' }, { live: false });
  assert.match(approved, /class="aic-tool" data-status="done"/);
  assert.match(approved, /<span class="aic-tool-approved">Approved<\/span>/);
});

test('a tool the site hides and names nowhere shows its card under a generic name', () => {
  const turnHidden = drawn({ visible: false, approval: { status: 'pending', title: undefined }, decide });
  assert.match(turnHidden, /Order a book/, 'the site\'s label still names it');
  const turn: ChatTurn = { question: 'q', answer: '', tools: [{ call: { ...CALL, name: 'internal_refund' },
    result: null, visible: false, approval: { status: 'pending' }, decide }] };
  const html = drawnTurn(turn);
  assert.match(html, /<span class="aic-approval-action">This action<\/span>/);
  assert.ok(!html.includes('internal_refund'));
});

test('the card of a tool whose title is empty or holds only spaces names the tool, waiting or blocked', () => {
  const call = { id: 'd1', name: 'delete_all', arguments: {} };
  for (const title of ['', '   ']) {
    const tool = { name: 'delete_all', title, description: 'Delete every order', inputSchema: {} };
    let turn: ChatTurn = { question: 'Clean up my orders', answer: '', tools: [] };
    const approval = runApproval({
      setting: 'ask', memory: createApprovalMemory(), guard: createChatGuard(), allowAnyway: decide,
      updateTurn: (change) => {
        turn = change(turn);
      },
      callShown: decide, keepBlock: decide,
    });
    void approval.ask({ call, tool, reason: 'mode', fellBack: false });
    assert.match(drawnTurn(turn), /Approve this action\? <span class="aic-approval-action">delete_all<\/span>/, title);
    approval.onUpdate?.(call, { status: 'blocked', reason: 'You did not ask for it.' }, tool);
    assert.match(drawnTurn(turn, false), /Action blocked <span class="aic-approval-action">delete_all<\/span>/, title);
  }
});

test('a card at the factor\'s step offers the passkey or a code field in place of Approve, then says it checks', () => {
  const passkey = drawn({ approval: { status: 'pending', step: 'verify', factor: 'passkey' }, decide });
  assert.match(passkey, /Confirm this action with your second factor <span class="aic-approval-action">/);
  assert.deepEqual(buttons(passkey), ['Confirm with a passkey', 'Decline']);
  const code = drawn({ approval: { status: 'pending', step: 'verify', factor: 'code' }, decide });
  assert.deepEqual(buttons(code), ['Confirm', 'Decline']);
  assert.match(code, /<input[^>]*autoComplete="one-time-code"|<input[^>]*autocomplete="one-time-code"/);
  assert.match(code, /<input[^>]*dir="ltr"/);
  const checking = drawn({ approval: { status: 'pending', step: 'verify', factor: 'code', checking: true } });
  assert.deepEqual(buttons(checking), []);
  assert.match(checking, /role="status">Checking</);
  const wrong = drawn({ approval: { status: 'declined', step: 'verify', reason: 'That code is not right.' } });
  assert.match(wrong, /Declined<\/span><\/p><p class="aic-approval-note">That code is not right\.<\/p>/);
});

test('a call handed to a second person names who was asked with Withdraw, then shows the outcome', () => {
  const ticket = { id: 'c1', approver: 'Dana', expiresAt: 1 };
  const waiting = drawn({ approval: { status: 'cosigning', ticket }, withdraw: decide });
  assert.match(waiting, /Waiting for approval by Dana/);
  assert.deepEqual(buttons(waiting), ['Withdraw the request']);
  assert.match(drawn({ approval: { status: 'cosigning', ticket } }, { locale: 'he' }), /ממתין לאישור של Dana/);
  const approved = drawn({ approval: { status: 'cosigned', ticket, result: 'Order 7 was deleted.' } });
  assert.match(approved, /Approved by Dana<\/p><p class="aic-approval-reason">Order 7 was deleted\.<\/p>/);
  assert.deepEqual(buttons(approved), []);
  assert.match(drawn({ approval: { status: 'refused', ticket } }), /Refused by Dana/);
  assert.match(drawn({ approval: { status: 'withdrawn', ticket } }), /Request withdrawn/);
  assert.match(drawn({ approval: { status: 'expired', ticket } }), /Not answered in time/);
});

test('every language gives every word of the card, with no dash between words', () => {
  const keys = Object.keys(builtInApprovalMessages.en) as (keyof ApprovalMessages)[];
  for (const [locale, messages] of Object.entries(builtInApprovalMessages)) {
    for (const key of keys) {
      assert.ok(messages[key].trim(), `${locale} ${key}`);
      assert.ok(!/[–—]| - /.test(messages[key]), `${locale} ${key}`);
    }
  }
  assert.equal(builtInApprovalMessages.fr.allowAnyway, 'Autoriser quand même');
  assert.equal(builtInApprovalMessages.fr.approvalBlocked, 'Action bloquée');
});
