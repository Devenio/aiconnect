// The second factor and the second person in the conversation loop (approval/secondFactor.ts): a verified call runs
// with the token the site's server issued, a wrong code, a closed passkey prompt, a declined card, a card left past its
// delay, a factor still open when the delay ends and a token that is not a non empty string run nothing and the model
// reads that the visitor declined or did not answer, Auto and Trust never skip either check, a
// call handed to a second person tells the model whom it waits for, a ticket the chat cannot follow reads as not sent,
// a ticket that comes back after Stop is withdrawn, and a rule asking for both hands the visitor's token to the second
// person, or settles the card as declined when the request for that person is not sent.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import type { ConversationApproval } from './approval/approvalGate.ts';
import { DECLINED, expired } from './approval/approvalGate.ts';
import { createApprovalMemory } from './approval/approvalMemory.ts';
import type { ApprovalAnswer, ApprovalPolicy, ApprovalRequest, ApprovalUpdate } from './approval/approvalPolicy.ts';
import { approvalPolicyOf } from './approval/approvalPolicy.ts';
import { NO_COSIGN, UNSENT_COSIGN, waitingForApproval } from './approval/secondFactor.ts';
import type { CosignRequest, CosignTicket, VerifyRequest } from './approval/secondFactor.ts';
import { runConversation } from './toolLoop.ts';
import type { ChatMessage, ChatRequest, ProviderSession, ToolCall, ToolCallOptions, ToolSource } from './types.ts';

function playedSession(replies: ChatMessage[]) {
  const requests: ChatRequest[] = [];
  const session: ProviderSession = {
    providerId: 'test', model: 'test',
    chat: async (request) => {
      requests.push(request);
      const message = replies.shift() as ChatMessage & { role: 'assistant' };
      return { message, finishReason: message.toolCalls?.length ? 'toolCalls' : 'stop', model: 'm' };
    },
  };
  return { session, requests };
}

// The shop's refund, which a `verify` rule holds back, and the deletion, which a `cosign` rule holds back. Each run
// keeps the options it received, the approval token among them.
function shop() {
  const ran: { name: string; options?: ToolCallOptions }[] = [];
  const tools: ToolSource = {
    listTools: async () => [
      { name: 'refund_order', title: 'Refund an order', description: 'Refund', inputSchema: {} },
      { name: 'delete_order', title: 'Delete an order', description: 'Delete', inputSchema: {} },
    ],
    callTool: async (name, _args, options) => {
      ran.push({ name, options });
      return `${name} done`;
    },
  };
  return { tools, ran };
}

const REFUND: ToolCall = { id: 'r1', name: 'refund_order', arguments: { order: 7 } };
const DELETE: ToolCall = { id: 'd1', name: 'delete_order', arguments: { order: 7 } };
const calling = (call: ToolCall): ChatMessage => ({ role: 'assistant', content: '', toolCalls: [call] });
const says = (content: string): ChatMessage => ({ role: 'assistant', content });
const QUESTION: ChatMessage[] = [{ role: 'system', content: 'You run a shop.' }, { role: 'user', content: 'Do it' }];

// An approval whose cards take the next of `answers`, noting the cards and the updates.
function answering(policy: ApprovalPolicy, answers: (ApprovalAnswer | 'never')[]) {
  const cards: ApprovalRequest[] = [];
  const updates: ApprovalUpdate[] = [];
  const approval: ConversationApproval = {
    policy: approvalPolicyOf(policy),
    memory: createApprovalMemory(),
    ask: (request) => {
      cards.push(request);
      const answer = answers.shift() ?? 'never';
      return answer === 'never' ? new Promise(() => undefined) : Promise.resolve(answer);
    },
    onUpdate: (_call, update) => updates.push(update),
  };
  return { approval, cards, updates };
}

// A site whose server accepts the code 123456 and a passkey, and issues a token for each call it checked.
function factorSite(factor: 'passkey' | 'code') {
  const checked: VerifyRequest[] = [];
  const verifyAction = async (request: VerifyRequest) => {
    checked.push(request);
    if (factor === 'code' && request.code !== '123456') {
      throw new Error('That code is not right');
    }
    return `token-for-${request.call.id}`;
  };
  return { checked, policy: { factor, verifyAction } };
}

test('a verified call runs once with the token the site\'s server issued, in Ask, Auto and Trust', async () => {
  for (const mode of ['ask', 'auto', 'trust'] as const) {
    const { tools, ran } = shop();
    const site = factorSite('code');
    const { session, requests } = playedSession([calling(REFUND), says('Refunded.')]);
    const { approval, cards, updates } = answering(
      { mode, rules: [{ tool: 'refund_order', effect: 'verify' }], ...site.policy }, [{ code: '123456' }],
    );
    await runConversation({ session, tools, messages: QUESTION, approval });
    assert.equal(cards.length, 1, mode);
    assert.equal(cards[0].step, 'verify');
    assert.equal(cards[0].factor, 'code');
    assert.equal(site.checked[0].code, '123456');
    assert.equal(site.checked[0].signal.aborted, false);
    const runs = ran.map(({ name, options }) => [name, options?.approvalToken]);
    assert.deepEqual(runs, [['refund_order', 'token-for-r1']]);
    assert.deepEqual(updates.map((update) => update.status), ['approved']);
    assert.equal(requests[1].messages.at(-1)?.content, 'refund_order done');
  }
});

test('a factor card answered with anything but verify or a code fails closed and checks no factor', async () => {
  for (const answer of ['approve', 'approveKind', false, undefined, 'deny', { code: 123456 }, { pin: '123456' }]) {
    const { tools, ran } = shop();
    const site = factorSite('code');
    const { session } = playedSession([calling(REFUND), says('Not refunded.')]);
    const { approval, updates } = answering(
      { mode: 'trust', rules: [{ tool: 'refund_order', effect: 'verify' }], ...site.policy }, [],
    );
    approval.ask = async () => answer as unknown as ApprovalAnswer;
    await runConversation({ session, tools, messages: QUESTION, approval });
    const shown = JSON.stringify(answer) ?? 'undefined';
    assert.equal(ran.length, 0, shown);
    assert.equal(site.checked.length, 0, shown);
    assert.deepEqual(updates.map((update) => update.status), ['declined'], shown);
  }
});

test('a wrong code, a closed passkey prompt, a declined card and a card past its delay run nothing', async () => {
  const cases: { factor: 'passkey' | 'code'; answer: ApprovalAnswer | 'never'; refusal: string }[] = [
    { factor: 'code', answer: { code: '000000' }, refusal: DECLINED },
    { factor: 'passkey', answer: 'verify', refusal: DECLINED },
    { factor: 'code', answer: 'decline', refusal: DECLINED },
    { factor: 'code', answer: 'never', refusal: expired(20) },
  ];
  for (const { factor, answer, refusal } of cases) {
    const { tools, ran } = shop();
    const site = factorSite(factor);
    const closedPrompt = async () => {
      throw new DOMException('The operation either timed out or was not allowed.', 'NotAllowedError');
    };
    const verifyAction = factor === 'passkey' ? closedPrompt : site.policy.verifyAction;
    const { session, requests } = playedSession([calling(REFUND), says('Not refunded.')]);
    const { approval, updates } = answering({
      mode: 'trust', timeoutMs: 20, rules: [{ tool: 'refund_order', effect: 'verify' }], factor, verifyAction,
    }, [answer]);
    await runConversation({ session, tools, messages: QUESTION, approval });
    assert.equal(ran.length, 0);
    assert.equal(requests[1].messages.at(-1)?.content, refusal);
    assert.equal(updates.at(-1)?.status, answer === 'never' ? 'expired' : 'declined');
  }
});

test('a factor still open when the card\'s delay ends counts as declined, and its signal aborts to close the prompt',
  async () => {
    const { tools, ran } = shop();
    let signal: AbortSignal | undefined;
    const verifyAction = (request: VerifyRequest) => {
      signal = request.signal;
      return new Promise<string>(() => undefined);
    };
    const { session, requests } = playedSession([calling(REFUND), says('Not refunded.')]);
    const { approval, updates } = answering({
      mode: 'trust', timeoutMs: 30, rules: [{ tool: 'refund_order', effect: 'verify' }], factor: 'passkey',
      verifyAction,
    }, ['verify']);
    await runConversation({ session, tools, messages: QUESTION, approval });
    assert.equal(signal?.aborted, true);
    assert.equal((signal?.reason as DOMException).name, 'TimeoutError');
    assert.equal(ran.length, 0);
    assert.deepEqual(updates.map((update) => update.status), ['declined']);
    assert.equal(requests[1].messages.at(-1)?.content, DECLINED);
  });

test('an empty token or a token that is not a string counts as declined, so no call runs without a token',
  async () => {
    for (const token of ['', undefined, null, 42, {}]) {
      const { tools, ran } = shop();
      const verifyAction = async () => token as string;
      const { session, requests } = playedSession([calling(REFUND), says('Not refunded.')]);
      const { approval, updates } = answering({
        mode: 'trust', rules: [{ tool: 'refund_order', effect: 'verify' }], factor: 'passkey', verifyAction,
      }, ['verify']);
      await runConversation({ session, tools, messages: QUESTION, approval });
      assert.equal(ran.length, 0, String(token));
      assert.deepEqual(updates.map((update) => update.status), ['declined']);
      assert.equal(requests[1].messages.at(-1)?.content, DECLINED);
    }
  });

test('a call handed to a second person tells the model whom it waits for, and runs nothing in the page', async () => {
  for (const mode of ['ask', 'auto', 'trust'] as const) {
    const { tools, ran } = shop();
    const asked: CosignRequest[] = [];
    const requestCosign = async (request: CosignRequest) => {
      asked.push(request);
      return { id: 'c1', approver: 'Dana, the store manager' };
    };
    const { session, requests } = playedSession([calling(DELETE), says('It waits for Dana.')]);
    const before = Date.now();
    const { approval, cards, updates } = answering(
      { mode, rules: [{ tool: 'delete_order', effect: 'cosign' }], requestCosign, cosignTimeoutMs: 60_000 }, [],
    );
    await runConversation({ session, tools, messages: QUESTION, approval });
    assert.equal(ran.length, 0);
    assert.equal(cards.length, 0);
    assert.equal(asked[0].call.id, 'd1');
    assert.ok(asked[0].expiresAt >= before + 60_000 && asked[0].expiresAt <= Date.now() + 60_000);
    assert.equal(updates[0].status, 'cosigning');
    const ticket = { id: 'c1', approver: 'Dana, the store manager', expiresAt: asked[0].expiresAt };
    assert.deepEqual(updates[0].ticket, ticket);
    assert.equal(requests[1].messages.at(-1)?.content, waitingForApproval('Dana, the store manager'));
  }
});

test('a request the site cannot send runs nothing, and a cosign waits 24 hours when the site sets no delay',
  async () => {
    const { tools, ran } = shop();
    const failing = async () => {
      throw new Error('The approval service is down');
    };
    const { session, requests } = playedSession([calling(DELETE), says('Not sent.')]);
    const { approval, updates } = answering(
      { mode: 'trust', rules: [{ tool: 'delete_order', effect: 'cosign' }], requestCosign: failing }, [],
    );
    await runConversation({ session, tools, messages: QUESTION, approval });
    assert.equal(ran.length, 0);
    assert.deepEqual(updates, []);
    assert.equal(requests[1].messages.at(-1)?.content, UNSENT_COSIGN);

    let expiresAt = 0;
    const kept = answering({ mode: 'trust', rules: [{ tool: 'delete_order', effect: 'cosign' }],
      requestCosign: async (request) => {
        expiresAt = request.expiresAt;
        return { id: 'c2', approver: 'Dana' };
      } }, []);
    const before = Date.now();
    await runConversation({ session: playedSession([calling(DELETE), says('Waits.')]).session, tools,
      messages: QUESTION, approval: kept.approval });
    assert.ok(expiresAt - before >= 24 * 60 * 60_000 && expiresAt - Date.now() <= 24 * 60 * 60_000);
  });

// A ticket the site's `requestCosign` resolves to in a shape the chat cannot follow, from the audit of 15 December
// 2026: none counts as sent, none shows a cosigning card, and one whose id is a text is withdrawn.
const MALFORMED_TICKETS: { ticket: unknown; withdrawn: boolean }[] = [
  { ticket: undefined, withdrawn: false },
  { ticket: null, withdrawn: false },
  { ticket: {}, withdrawn: false },
  { ticket: { id: 7, approver: null }, withdrawn: false },
  { ticket: { id: '', approver: 'Dana' }, withdrawn: false },
  { ticket: { id: 'c5', approver: '' }, withdrawn: true },
  { ticket: { id: 'c6' }, withdrawn: true },
  { ticket: 'c7', withdrawn: false },
];

for (const { ticket, withdrawn } of MALFORMED_TICKETS) {
  test(`a cosign ticket ${JSON.stringify(ticket) ?? 'undefined'} reads as not sent and runs nothing`, async () => {
    const { tools, ran } = shop();
    const withdrawals: unknown[] = [];
    const { session, requests } = playedSession([calling(DELETE), says('Not sent.')]);
    const { approval, updates } = answering({
      mode: 'trust', rules: [{ tool: 'delete_order', effect: 'cosign' }],
      requestCosign: async () => ticket as { id: string; approver: string },
      withdrawCosign: async (each) => {
        withdrawals.push(each.id);
      },
    }, []);
    await runConversation({ session, tools, messages: QUESTION, approval });
    await setImmediate();
    assert.equal(ran.length, 0);
    assert.deepEqual(updates, []);
    assert.equal(requests[1].messages.at(-1)?.content, UNSENT_COSIGN);
    assert.deepEqual(withdrawals, withdrawn ? [(ticket as { id: string }).id] : []);
  });
}

test('a cosign ticket that comes back after Stop is withdrawn, so the second person cannot approve it', async () => {
  const { tools, ran } = shop();
  const withdrawals: CosignTicket[] = [];
  let created: (ticket: { id: string; approver: string }) => void = () => undefined;
  const asking = Promise.withResolvers<void>();
  const stop = new AbortController();
  const { approval, updates } = answering({
    mode: 'trust', rules: [{ tool: 'delete_order', effect: 'cosign' }],
    requestCosign: () => {
      asking.resolve();
      return new Promise((resolve) => {
        created = resolve;
      });
    },
    withdrawCosign: async (ticket) => {
      withdrawals.push(ticket);
    },
  }, []);
  const run = runConversation({ session: playedSession([calling(DELETE)]).session, tools, messages: QUESTION,
    approval, signal: stop.signal });
  await asking.promise;
  stop.abort();
  await assert.rejects(run, { name: 'AbortError' });
  assert.deepEqual(withdrawals, []);
  created({ id: 'site-ticket-1', approver: 'Dana' });
  await setImmediate();
  assert.equal(withdrawals.length, 1);
  assert.equal(withdrawals[0].id, 'site-ticket-1');
  assert.deepEqual(updates, []);
  assert.deepEqual(ran, []);
});

test('a rule asking for both takes the factor first, then hands the visitor\'s token to the second person',
  async () => {
    const { tools, ran } = shop();
    const site = factorSite('passkey');
    const asked: CosignRequest[] = [];
    const requestCosign = async (request: CosignRequest) => {
      asked.push(request);
      return { id: 'c3', approver: 'Dana' };
    };
    const { session, requests } = playedSession([calling(DELETE), says('Waits for Dana.')]);
    const { approval, cards, updates } = answering({
      mode: 'trust', rules: [{ tool: 'delete_order', effect: ['cosign', 'verify'] }], ...site.policy, requestCosign,
    }, ['verify']);
    await runConversation({ session, tools, messages: QUESTION, approval });
    assert.equal(ran.length, 0);
    assert.equal(cards[0].factor, 'passkey');
    assert.equal(asked[0].approvalToken, 'token-for-d1');
    assert.deepEqual(updates.map((update) => update.status), ['approved', 'cosigning']);
    assert.equal(requests[1].messages.at(-1)?.content, waitingForApproval('Dana'));
  });

test('a rule asking for both settles the card as declined when the request for the second person is not sent',
  async () => {
    const unsent: [string, ApprovalPolicy['requestCosign'], string][] = [
      ['a request that fails', async () => {
        throw new Error('The approval service is down');
      }, UNSENT_COSIGN],
      ['a ticket the chat cannot follow', async () => ({ id: '', approver: 'Dana' }), UNSENT_COSIGN],
      ['no way to ask', undefined, NO_COSIGN],
    ];
    for (const [name, requestCosign, refusal] of unsent) {
      const { tools, ran } = shop();
      const { session, requests } = playedSession([calling(DELETE), says('Not sent.')]);
      const { approval, updates } = answering({
        mode: 'trust', rules: [{ tool: 'delete_order', effect: ['verify', 'cosign'] }], ...factorSite('passkey').policy,
        requestCosign,
      }, ['verify']);
      await runConversation({ session, tools, messages: QUESTION, approval });
      assert.equal(ran.length, 0, name);
      assert.deepEqual(updates.map((update) => update.status), ['approved', 'declined'], name);
      assert.equal(requests[1].messages.at(-1)?.content, refusal, name);
    }
  });

test('a Stop once the factor passed sends no request for the second person and runs nothing', async () => {
  const { tools, ran } = shop();
  const asked: CosignRequest[] = [];
  const requestCosign = async (request: CosignRequest) => {
    asked.push(request);
    return { id: 'c4', approver: 'Dana' };
  };
  const stop = new AbortController();
  const { session } = playedSession([calling(DELETE), says('Waits for Dana.')]);
  const { approval } = answering({
    mode: 'trust', rules: [{ tool: 'delete_order', effect: ['verify', 'cosign'] }], ...factorSite('passkey').policy,
    requestCosign,
  }, ['verify']);
  approval.onUpdate = (_call, update) => {
    if (update.status === 'approved') {
      stop.abort();
    }
  };
  await assert.rejects(runConversation({ session, tools, messages: QUESTION, approval, signal: stop.signal }),
    { name: 'AbortError' });
  assert.deepEqual(asked, []);
  assert.deepEqual(ran, []);
});

test('a policy refuses verifyAction without its factor, and a cosign delay that is not a finite delay above 0', () => {
  const verifyAction = async () => 'token';
  assert.throws(() => approvalPolicyOf({ verifyAction }), TypeError);
  for (const cosignTimeoutMs of [0, -1, Number.NaN, Infinity]) {
    assert.throws(() => approvalPolicyOf({ cosignTimeoutMs }), RangeError);
  }
  assert.doesNotThrow(() => approvalPolicyOf({ factor: 'code', verifyAction, cosignTimeoutMs: 60_000 }));
});
