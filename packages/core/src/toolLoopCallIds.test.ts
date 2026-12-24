// The loop gives each call of an answer an id no earlier call of the conversation used, before the approval gate, the
// hooks and the messages it returns read the answer (callIds.ts). On main at 9d8e164, 23 December 2026, two answers of
// one question could ask for two orders under `call_0`, from a session that names its calls so or from a web account
// whose provider names none, and the card and the hooks of the second order carried the first order's id.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ApprovalRequest } from './approval/approvalPolicy.ts';
import { createApprovalMemory } from './approval/approvalMemory.ts';
import { runConversation } from './toolLoop.ts';
import type { ChatMessage, ChatRequest, ProviderSession, ToolCall, ToolSource } from './types.ts';
import { webSession } from './webAccounts/openAiCompatibleSession.ts';
import type { HttpFetch } from './webAccounts/openAiCompatibleSession.ts';

const FIRST = { title: 'Piranesi', copies: 1 };
const SECOND = { title: 'The Hobbit', copies: 5 };
const QUESTION: ChatMessage[] = [{ role: 'system', content: 'You sell books.' }, { role: 'user', content: 'Order' }];

function shop() {
  const ran: unknown[] = [];
  const tools: ToolSource = {
    listTools: async () => [{ name: 'place_order', description: 'Order copies of a book', inputSchema: {} }],
    callTool: async (_name, args, options) => {
      ran.push({ callId: options?.callId, ...args });
      return `order ${ran.length} placed`;
    },
  };
  return { tools, ran };
}

// A session that asks for one order per answer under `call_0`, then answers in text, and keeps every request.
function numberingFromZero(...orders: Record<string, unknown>[]) {
  const requests: ChatRequest[] = [];
  const session: ProviderSession = {
    providerId: 'test', model: 'm',
    chat: async (request) => {
      requests.push(request);
      const order = orders.shift();
      if (!order) {
        return { message: { role: 'assistant', content: 'Done.' }, finishReason: 'stop', model: 'm' };
      }
      const toolCalls: ToolCall[] = [{ id: 'call_0', name: 'place_order', arguments: order }];
      return { message: { role: 'assistant', content: '', toolCalls }, finishReason: 'toolCalls', model: 'm' };
    },
  };
  return { session, requests };
}

// The calls each answer asks for and the call each result answers, by id.
const idsOf = (messages: readonly ChatMessage[]) => messages.flatMap((message) => {
  if (message.role === 'tool') {
    return [`result ${message.toolCallId}`];
  }
  return message.role === 'assistant' ? (message.toolCalls ?? []).map((call) => `call ${call.id}`) : [];
});

test('two answers of one question that ask under the same id get ids of their own, on the card and in the results',
  async () => {
    const { tools, ran } = shop();
    const { session, requests } = numberingFromZero(FIRST, SECOND);
    const cards: ApprovalRequest[] = [];
    const started: string[] = [];
    const added = await runConversation({
      session, tools, messages: QUESTION, onToolCall: (call) => started.push(call.id),
      approval: {
        policy: { mode: 'ask' }, memory: createApprovalMemory(),
        ask: async (request) => {
          cards.push(request);
          return 'approve';
        },
      },
    });
    assert.deepEqual(cards.map(({ call }) => [call.id, call.arguments]), [['call_0', FIRST], ['call_1', SECOND]]);
    assert.deepEqual(started, ['call_0', 'call_1']);
    assert.deepEqual(ran, [{ callId: 'call_0', ...FIRST }, { callId: 'call_1', ...SECOND }]);
    const paired = ['call call_0', 'result call_0', 'call call_1', 'result call_1'];
    assert.deepEqual(idsOf(added), paired);
    assert.deepEqual(idsOf(requests.at(-1)!.messages), paired);
  });

test('an answer that repeats the id of a call an earlier question asked for gets one of its own', async () => {
  const { tools, ran } = shop();
  const earlier: ChatMessage[] = [
    ...QUESTION,
    { role: 'assistant', content: '', toolCalls: [{ id: 'call_0', name: 'place_order', arguments: FIRST }] },
    { role: 'tool', toolCallId: 'call_0', name: 'place_order', content: 'order 1 placed' },
    { role: 'assistant', content: 'Ordered.' }, { role: 'user', content: 'And The Hobbit' },
  ];
  const added = await runConversation({ session: numberingFromZero(SECOND).session, tools, messages: earlier });
  assert.deepEqual(ran, [{ callId: 'call_1', ...SECOND }]);
  assert.deepEqual(idsOf(added), ['call call_1', 'result call_1']);
});

// A provider stream that names no call id, which OpenAI's chat format allows.
function streamOf(events: unknown[]): Response {
  const text = events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('') + 'data: [DONE]\n\n';
  return new Response(text, { headers: { 'content-type': 'text/event-stream' } });
}

const orderWithoutId = (order: Record<string, unknown>) => streamOf([{ choices: [{
  delta: { tool_calls: [{ index: 0, function: { name: 'place_order', arguments: JSON.stringify(order) } }] },
  finish_reason: 'tool_calls',
}] }]);

test('a web account whose provider names no call id numbers each answer\'s calls past the conversation\'s',
  async () => {
    const bodies: { messages: { role: string; tool_calls?: { id: string }[]; tool_call_id?: string }[] }[] = [];
    const replies = [orderWithoutId(FIRST), orderWithoutId(SECOND),
      streamOf([{ choices: [{ delta: { content: 'Done.' }, finish_reason: 'stop' }] }])];
    const fetch: HttpFetch = async (_url, init) => {
      bodies.push(JSON.parse(String(init.body)) as (typeof bodies)[number]);
      return replies.shift()!;
    };
    const session = webSession({
      providerId: 'openrouter', providerName: 'OpenRouter', model: 'openrouter/auto',
      endpoint: 'https://openrouter.test/v1/chat/completions',
      credential: async () => ({ account: 'openrouter', key: 'sk-or-v1-played' }),
      renew: async () => null, onRefused: () => undefined, fetch,
    });
    const { tools, ran } = shop();
    await runConversation({ session, tools, messages: QUESTION });
    assert.deepEqual(ran, [{ callId: 'call_0', ...FIRST }, { callId: 'call_1', ...SECOND }]);
    const read = bodies.at(-1)!.messages.flatMap((message) => (message.role === 'tool'
      ? [`result ${message.tool_call_id}`] : (message.tool_calls ?? []).map((call) => `call ${call.id}`)));
    assert.deepEqual(read, ['call call_0', 'result call_0', 'call call_1', 'result call_1']);
  });
