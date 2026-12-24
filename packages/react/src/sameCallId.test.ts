// A tool call's card shows the call its Approve runs. Two answers of one question ask for different orders under the
// same call id, `call_0`: from a session that names its calls so, and from a web account whose provider names none,
// which the OpenAI wire numbered from `call_0` in each answer. On main at 9d8e164, 23 December 2026, the second card
// showed the first order and its Approve ran the second. Each call now gets an id that no earlier call of the
// conversation and no call the chat shows holds (callIds.ts of the core), and the provider reads each result under its
// own call's id. A card a Stop left on the turn, whose call left the conversation, keeps its id to itself.

import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import type { ChatMessage, ChatRequest, ProviderSession, ToolSource } from '@tensorpass/aiconnect';
import type { ApprovalSetting } from '@tensorpass/aiconnect/approval';
import type { ChatTurn, ToolActivity } from './useAiChat.ts';
import { answer, cells, connect, useAiChat } from './chatHook.testing.ts';
import { webSession } from '../../core/src/webAccounts/openAiCompatibleSession.ts';
import type { HttpFetch } from '../../core/src/webAccounts/openAiCompatibleSession.ts';

const FIRST = { title: 'Piranesi', copies: 1 };
const SECOND = { title: 'The Hobbit', copies: 5 };

const turns = () => cells.values[5] as ChatTurn[];
const transcript = () => (cells.values[1] as { current: ChatMessage[] }).current;

async function until(ready: () => unknown) {
  for (let tries = 0; tries < 2000 && !ready(); tries += 1) {
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
}

// The activity of the last turn whose card waits for the visitor.
const waiting = () => turns().at(-1)?.tools.find((activity) => activity.decide);

async function pendingCard(): Promise<ToolActivity> {
  await until(waiting);
  const card = waiting();
  assert.ok(card, 'a card waits for the visitor');
  return card;
}

// The shop's tools, which record the arguments of every run.
function shop() {
  const ran: Record<string, unknown>[] = [];
  const tool = (name: string, title: string) => ({
    name, title, description: title, inputSchema: { type: 'object' },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  });
  const tools: ToolSource = {
    listTools: async () => [tool('place_order', 'Place an order'), tool('gift_wrap', 'Wrap a book')],
    callTool: async (name, args) => {
      ran.push({ tool: name, ...args });
      return JSON.stringify({ order: ran.length, ...args });
    },
  };
  return { tools, ran };
}

// The chats of the test that runs, stopped once it ends, so a card a failed assertion left waiting holds no timer.
const opened: { stop: () => void }[] = [];
afterEach(() => opened.splice(0).forEach((chat) => chat.stop()));

function useChatWith(session: ProviderSession, tools: ToolSource, approval: ApprovalSetting) {
  connect(session);
  const chat = useAiChat({ system: 'You sell books.', tools, approval });
  opened.push(chat);
  return chat;
}

// The calls each answer of `messages` asks for and the call each result answers, by id.
const idsOf = (messages: readonly ChatMessage[]) => messages.flatMap((message) => {
  if (message.role === 'tool') {
    return [`result ${message.toolCallId}`];
  }
  return message.role === 'assistant' ? (message.toolCalls ?? []).map((call) => `call ${call.id}`) : [];
});

// The shop's chat in Ask on `session`, with the runs of its tools.
function useShopChat(session: ProviderSession) {
  const { tools, ran } = shop();
  return { chat: useChatWith(session, tools, 'ask'), ran };
}

// Asks for the first order, approves its card, then approves the card of the second order the next answer asks for.
async function orderTwice({ chat, ran }: ReturnType<typeof useShopChat>) {
  const sent = chat.send('Order Piranesi, then five copies of The Hobbit');
  const first = await pendingCard();
  assert.deepEqual(first.call.arguments, FIRST);
  first.decide?.('approve');
  await until(() => ran.length === 1);
  const second = await pendingCard();
  assert.deepEqual(second.call.arguments, SECOND, 'the second card shows the second order');
  second.decide?.('approve');
  await sent;
  assert.deepEqual(ran, [{ tool: 'place_order', ...FIRST }, { tool: 'place_order', ...SECOND }]);
  const shown = turns().at(-1)!.tools.map(({ call, result }) => ({ id: call.id, arguments: call.arguments, result }));
  assert.deepEqual(shown, [
    { id: 'call_0', arguments: FIRST, result: JSON.stringify({ order: 1, ...FIRST }) },
    { id: 'call_1', arguments: SECOND, result: JSON.stringify({ order: 2, ...SECOND }) },
  ]);
  assert.deepEqual(idsOf(transcript()), ['call call_0', 'result call_0', 'call call_1', 'result call_1']);
}

test('two answers that ask for their orders under the same call id each show their own order on the card', async () => {
  const requests: ChatRequest[] = [];
  const session: ProviderSession = {
    providerId: 'aiwallet', model: 'm',
    chat: async (request) => {
      requests.push(request);
      const order = [FIRST, SECOND][requests.length - 1];
      if (!order) {
        return answer(request, 'Done.');
      }
      const toolCalls = [{ id: 'call_0', name: 'place_order', arguments: order }];
      return { message: { role: 'assistant', content: '', toolCalls }, finishReason: 'toolCalls', model: 'm' };
    },
  };
  await orderTwice(useShopChat(session));
  assert.deepEqual(idsOf(requests.at(-1)!.messages), ['call call_0', 'result call_0', 'call call_1', 'result call_1']);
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
    await orderTwice(useShopChat(webSession({
      providerId: 'openrouter', providerName: 'OpenRouter', model: 'openrouter/auto',
      endpoint: 'https://openrouter.test/v1/chat/completions',
      credential: async () => ({ account: 'openrouter', key: 'sk-or-v1-played' }),
      renew: async () => null, onRefused: () => undefined, fetch,
    })));
    const read = bodies.at(-1)!.messages.flatMap((message) => (message.role === 'tool'
      ? [`result ${message.tool_call_id}`] : (message.tool_calls ?? []).map((call) => `call ${call.id}`)));
    assert.deepEqual(read, ['call call_0', 'result call_0', 'call call_1', 'result call_1']);
  });

// A shop in Auto whose wrapping always asks: the classifier blocks the order, the wrap's card waits, and the visitor
// stops the turn, so the conversation keeps the blocked order and the wrap leaves it, while the turn still shows the
// wrap's card. Allow anyway runs the order, and the next answer asks for another wrap under `call_0` again.
test('an answer after Allow anyway takes no id of a card a Stop left on the turn, so each card keeps its call',
  async () => {
    const block = '{"allow":false,"reason":"The visitor did not confirm the order."}';
    const wrap = (title: string) => ({ name: 'gift_wrap', arguments: { title } });
    const answers = [
      [{ id: 'call_0', name: 'place_order', arguments: FIRST }, { id: 'call_1', ...wrap('Piranesi') }],
      [{ id: 'call_0', ...wrap('The Hobbit') }],
    ];
    const session: ProviderSession = {
      providerId: 'aiwallet', model: 'm',
      chat: async (request) => {
        if (request.options?.responseFormat) {
          return answer(request, block);
        }
        const toolCalls = answers.shift();
        return toolCalls
          ? { message: { role: 'assistant', content: '', toolCalls }, finishReason: 'toolCalls', model: 'm' }
          : answer(request, 'Done.');
      },
    };
    const { tools, ran } = shop();
    const chat = useChatWith(session, tools, { mode: 'auto', rules: [{ tool: 'gift_wrap', effect: 'ask' }] });
    const sent = chat.send('Order Piranesi, wrapped');
    await pendingCard();
    chat.stop();
    await sent;
    turns().at(-1)!.tools[0].allowAnyway?.();
    const card = await pendingCard();
    assert.deepEqual(card.call, { id: 'call_2', ...wrap('The Hobbit') }, 'the card shows the wrap the answer asks for');
    card.decide?.('approve');
    await until(() => turns().at(-1)!.answer.endsWith('Done.'));
    assert.deepEqual(ran, [{ tool: 'place_order', ...FIRST }, { tool: 'gift_wrap', title: 'The Hobbit' }]);
    const shown = turns().at(-1)!.tools.map(({ call, approval }) => [call.id, call.name, call.arguments.title,
      approval?.status]);
    assert.deepEqual(shown, [
      ['call_0', 'place_order', 'Piranesi', 'approved'],
      ['call_1', 'gift_wrap', 'Piranesi', 'pending'],
      ['call_2', 'gift_wrap', 'The Hobbit', 'approved'],
    ]);
  });
