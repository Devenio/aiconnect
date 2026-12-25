// A call id the model repeats in one answer runs once (toolLoop.ts), from the audit of 15 December 2026, as Hermes
// drops a repeated call in a turn: with no approval, in Trust, after Always approve on the first card, and for the
// calls an earlier page left waiting. The repeat reads that it did not run, passes no gate and reaches no hook.
// With approval, a call the visitor declined or let expire gets no second card when the model repeats it in the run.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DECLINED } from './approval/approvalGate.ts';
import type { ConversationApproval } from './approval/approvalGate.ts';
import { createApprovalMemory } from './approval/approvalMemory.ts';
import type { ApprovalAnswer, ApprovalMode, ApprovalRequest } from './approval/approvalPolicy.ts';
import { INTERRUPTED } from './toolError.ts';
import { runConversation } from './toolLoop.ts';
import type { ChatMessage, ProviderSession, ToolCall, ToolSource } from './types.ts';

const REPEATED = 'Tool error: this call repeats the id of an earlier call of the same answer, so it did not run';

function played(replies: ChatMessage[]): ProviderSession {
  return {
    providerId: 'test', model: 'test',
    chat: async () => {
      const message = (replies.shift() ?? { role: 'assistant', content: 'Done.' }) as ChatMessage & {
        role: 'assistant' };
      return { message, finishReason: message.toolCalls?.length ? 'toolCalls' : 'stop', model: 'm' };
    },
  };
}

function shop(resume?: ToolSource['resume']) {
  const ran: string[] = [];
  const tools: ToolSource = {
    listTools: async () => [{ name: 'refund_order', description: 'Refund an order', inputSchema: {} }],
    callTool: async (_name, _args, options) => {
      ran.push(options?.callId ?? '');
      return 'refunded';
    },
    ...(resume ? { resume } : {}),
  };
  return { tools, ran };
}

function approving(mode: ApprovalMode, answers: ApprovalAnswer[]) {
  const cards: ApprovalRequest[] = [];
  const approval: ConversationApproval = {
    policy: { mode }, memory: createApprovalMemory(),
    ask: async (request) => {
      cards.push(request);
      return answers.shift() ?? 'decline';
    },
  };
  return { approval, cards };
}

const REFUND: ToolCall = { id: 'c1', name: 'refund_order', arguments: { order: 7 } };
const calling = (...calls: ToolCall[]): ChatMessage => ({ role: 'assistant', content: '', toolCalls: calls });
const QUESTION: ChatMessage[] = [{ role: 'system', content: 'You run a shop.' }, { role: 'user', content: 'Refund' }];
const resultsOf = (added: ChatMessage[]) => added.flatMap((message) => (
  message.role === 'tool' ? [`${message.toolCallId}:${String(message.content)}`] : []));

const RUNS: { name: string; approval?: () => ReturnType<typeof approving> }[] = [
  { name: 'with no approval' },
  { name: 'in Trust', approval: () => approving('trust', []) },
  { name: 'after Always approve on the first card', approval: () => approving('ask', ['approveKind']) },
];

for (const { name, approval } of RUNS) {
  test(`the same call id twice in one answer runs once ${name}`, async () => {
    const { tools, ran } = shop();
    const shown: string[] = [];
    const gate = approval?.();
    const added = await runConversation({
      session: played([calling(REFUND, { ...REFUND, arguments: { order: 8 } }, { ...REFUND, id: 'c2' })]), tools,
      messages: QUESTION, approval: gate?.approval, onToolCall: (call) => shown.push(call.id),
    });
    assert.deepEqual(ran, ['c1', 'c2']);
    assert.deepEqual(shown, ['c1', 'c2']);
    assert.ok((gate?.cards.length ?? 0) <= 1, 'the repeat shows no card');
    assert.deepEqual(resultsOf(added), ['c1:refunded', `c1:${REPEATED}`, 'c2:refunded']);
  });
}

test('a repeated id among the calls an earlier page left waiting is resumed once and runs nothing more', async () => {
  const resumed: string[] = [];
  const { tools, ran } = shop((_name, id) => {
    resumed.push(id);
    return id === 'c1' ? Promise.resolve('refunded') : null;
  });
  const waiting = [...QUESTION, calling(REFUND, REFUND, { ...REFUND, id: 'c3' }, { ...REFUND, id: 'c3' })];
  const added = await runConversation({ session: played([]), tools, messages: waiting,
    approval: approving('trust', []).approval });
  assert.deepEqual(resumed, ['c1', 'c3']);
  assert.deepEqual(ran, []);
  assert.deepEqual(resultsOf(added), [`c3:${INTERRUPTED}`, `c3:${REPEATED}`, 'c1:refunded', `c1:${REPEATED}`]);
});

const contentsOf = (added: ChatMessage[]) => added.flatMap((message) => (
  message.role === 'tool' ? [message.content] : []));

test('a call the visitor declined gets no second card in the run, whatever the order of its keys', async () => {
  const { tools, ran } = shop();
  const first = { ...REFUND, arguments: { order: 7, reason: 'late' } };
  const again = { ...REFUND, id: 'c2', arguments: { reason: 'late', order: 7 } };
  const { approval, cards } = approving('ask', ['decline', 'approve']);
  const added = await runConversation({
    session: played([calling(first), calling(again)]), tools, messages: QUESTION, approval,
  });
  assert.equal(cards.length, 1);
  assert.equal(ran.length, 0);
  assert.deepEqual(contentsOf(added), [DECLINED, DECLINED]);
});

test('a card left to expire is not shown again for the same call, and a changed call gets its own card', async () => {
  const { tools, ran } = shop();
  const cards: string[] = [];
  const approval: ConversationApproval = {
    policy: { mode: 'ask', timeoutMs: 5 },
    ask: async (request) => {
      cards.push(request.call.id);
      return request.call.id === 'c1' ? new Promise<ApprovalAnswer>(() => undefined) : 'approve';
    },
  };
  const other = { ...REFUND, id: 'c3', arguments: { order: 8 } };
  const replies = [calling(REFUND), calling({ ...REFUND, id: 'c2' }), calling(other)];
  await runConversation({ session: played(replies), tools, messages: QUESTION, approval });
  assert.deepEqual(cards, ['c1', 'c3']);
  assert.deepEqual(ran, ['c3']);
});

test('the next question gets a new card for a call the visitor declined before', async () => {
  const { tools, ran } = shop();
  const { approval, cards } = approving('ask', ['decline', 'approve']);
  await runConversation({ session: played([calling(REFUND)]), tools, messages: QUESTION, approval });
  await runConversation({ session: played([calling(REFUND)]), tools, messages: QUESTION, approval });
  assert.equal(cards.length, 2);
  assert.equal(ran.length, 1);
});

test('a failed second factor is not a decline, so the repeated call gets a new card', async () => {
  const { tools, ran } = shop();
  const codes = ['0000', '1234'];
  const cards: string[] = [];
  const approval: ConversationApproval = {
    policy: {
      mode: 'ask', rules: [{ tool: 'refund_order', effect: 'verify' }], factor: 'code',
      verifyAction: async ({ code }) => {
        if (code !== '1234') {
          throw new Error('Wrong code');
        }
        return 'token';
      },
    },
    ask: async (request) => {
      cards.push(request.call.id);
      return { code: codes.shift() ?? '' };
    },
  };
  const replies = [calling(REFUND), calling({ ...REFUND, id: 'c2' })];
  await runConversation({ session: played(replies), tools, messages: QUESTION, approval });
  assert.deepEqual(cards, ['c1', 'c2']);
  assert.deepEqual(ran, ['c2']);
});
