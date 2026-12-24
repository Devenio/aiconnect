// Tool approval in the hook: a call waits in its turn's tool activity with `decide` until the visitor approves or
// declines it, a Stop while it waits ends the turn, a hook with no `approval` runs the call with no card, and a call
// the Auto classifier blocked runs once with `allowAnyway` while the model's answer to it continues the turn. When that
// answer fails, the turn stays, since its exchange is already in the transcript, and when the visitor stopped the
// turn before the next request, its question and its block stay in the transcript for the model to read. A Stop
// while the classifier answers late starts no tool, and the call leaves the conversation as one that never started.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ChatMessage, ChatRequest, ChatResponse, ProviderSession, ToolSource } from '@tensorpass/aiconnect';
import { APPROVAL_INSTRUCTIONS } from '@tensorpass/aiconnect/approval';
import type { ApprovalSetting } from '@tensorpass/aiconnect/approval';
import { keptConversation, storedText } from './savedConversation.ts';
import type { SavedConversation } from './savedConversation.ts';
import type { ChatTurn } from './useAiChat.ts';
import { answer, cells, connect, useAiChat } from './chatHook.testing.ts';

const ORDER = { id: 'o1', name: 'place_order', arguments: { title: 'Piranesi' } };

// A session that says it orders and asks for the order first, then answers with `answers`, and gives the classifier
// `verdicts`.
function orderSession(answers: string[], verdicts: string[] = []) {
  const requests: ChatRequest[] = [];
  const session: ProviderSession = {
    providerId: 'aiwallet', model: 'm',
    chat: async (request): Promise<ChatResponse> => {
      if (request.options?.responseFormat) {
        return { message: { role: 'assistant', content: verdicts.shift() ?? '' }, finishReason: 'stop', model: 'm' };
      }
      requests.push(request);
      if (requests.length === 1) {
        request.onText?.('Ordering.');
        return { message: { role: 'assistant', content: 'Ordering.', toolCalls: [ORDER] }, finishReason: 'toolCalls',
          model: 'm' };
      }
      const text = answers.shift() ?? 'Done.';
      request.onText?.(text);
      return { message: { role: 'assistant', content: text }, finishReason: 'stop', model: 'm' };
    },
  };
  return { session, requests };
}

function shop() {
  const ran: string[] = [];
  const tools: ToolSource = {
    listTools: async () => [{ name: 'place_order', title: 'Place an order', description: 'Order', inputSchema: {} }],
    callTool: async (name) => {
      ran.push(name);
      return 'order 42 placed';
    },
  };
  return { tools, ran };
}

const turns = () => cells.values[5] as ChatTurn[];
const transcript = () => (cells.values[1] as { current: ChatMessage[] }).current;
const turnStarts = () => (cells.values[11] as { current: number[] }).current;

// Resolves once `ready` holds, or after 500 tries.
async function until(ready: () => unknown) {
  for (let tries = 0; tries < 500 && !ready(); tries += 1) {
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
}

// Resolves once the last turn's first tool waits for an answer.
async function card() {
  await until(() => turns().at(-1)?.tools[0]?.decide);
  return turns().at(-1)!.tools[0];
}

function useChatWith(session: ProviderSession, tools: ToolSource, approval?: ApprovalSetting) {
  connect(session);
  return useAiChat({ system: 'You sell books.', tools, approval });
}

test('a pending call waits with decide, and an approval runs it once', async () => {
  const { tools, ran } = shop();
  const chat = useChatWith(orderSession(['Ordered.']).session, tools, 'ask');
  const sent = chat.send('Order Piranesi');
  const waiting = await card();
  assert.deepEqual(waiting.approval, { status: 'pending', title: 'Place an order', offersKind: true,
    fellBack: false });
  assert.deepEqual(ran, []);
  waiting.decide?.('approve');
  await sent;
  const [activity] = turns()[0].tools;
  assert.equal(activity.approval?.status, 'approved');
  assert.equal(activity.decide, undefined);
  assert.equal(activity.result, 'order 42 placed');
  assert.deepEqual(ran, ['place_order']);
  assert.equal(turns()[0].answer, 'Ordering.\n\nOrdered.');
});

test('a declined call does not run, and the model\'s explanation ends the turn', async () => {
  const { tools, ran } = shop();
  const chat = useChatWith(orderSession(['I did not order it.']).session, tools, 'ask');
  const sent = chat.send('Order Piranesi');
  (await card()).decide?.('decline');
  await sent;
  assert.equal(turns()[0].tools[0].approval?.status, 'declined');
  assert.deepEqual(ran, []);
  // The text after a declined card opens a paragraph.
  assert.equal(turns()[0].answer, 'Ordering.\n\nI did not order it.');
});

// What the last turn shows from its last call on, as a site that draws its own card reads it.
function afterLastCall(): string {
  const { answer: text, tools } = turns().at(-1)!;
  return text.slice(tools.at(-1)?.answerBefore).trim();
}

test('a call keeps where the answer stood when the model asked for it, so a site leaves the announcement of a '
  + 'declined call out', async () => {
  const { tools } = shop();
  const chat = useChatWith(orderSession(['I did not order it.']).session, tools, 'ask');
  const sent = chat.send('Order Piranesi');
  const waiting = await card();
  const whileWaiting = afterLastCall();
  waiting.decide?.('decline');
  await sent;
  assert.equal(turns()[0].answer, 'Ordering.\n\nI did not order it.');
  assert.equal(whileWaiting, '');
  assert.equal(afterLastCall(), 'I did not order it.');
});

test('each call of a turn keeps its own place in the answer, with no approval too', async () => {
  const { tools } = shop();
  const steps = [
    { content: 'Checking.', toolCalls: [{ ...ORDER, id: 'a' }, { ...ORDER, id: 'b' }] },
    { content: 'One more.', toolCalls: [{ ...ORDER, id: 'c' }] },
    { content: 'All done.' },
  ];
  const session: ProviderSession = {
    providerId: 'aiwallet', model: 'm',
    chat: async (request) => {
      const { content, toolCalls } = steps.shift()!;
      return { ...answer(request, content), message: { role: 'assistant', content, toolCalls },
        finishReason: toolCalls ? 'toolCalls' : 'stop' };
    },
  };
  await useChatWith(session, tools).send('Order three');
  const [turn] = turns();
  assert.equal(turn.answer, 'Checking.\n\nOne more.\n\nAll done.');
  assert.deepEqual(turn.tools.map(({ call, answerBefore }) => [call.id, turn.answer.slice(0, answerBefore)]),
    [['a', 'Checking.'], ['b', 'Checking.'], ['c', 'Checking.\n\nOne more.']]);
  assert.equal(afterLastCall(), 'All done.');
});

test('a Stop that takes back the words before a waiting card moves the card\'s place back, so the answer that Allow '
  + 'anyway continues is read whole', async () => {
  const { tools } = shop();
  const wrapping: ToolSource = { ...tools, listTools: async () => [...await tools.listTools(),
    { name: 'gift_wrap', description: 'Wrap', inputSchema: {} }] };
  const block = '{"allow":false,"reason":"The visitor did not confirm the order."}';
  const wrap = { id: 'w1', name: 'gift_wrap', arguments: {} };
  const steps = [
    { content: 'Ordering.', toolCalls: [ORDER] },
    { content: 'The order was blocked, so I will wrap the book you have.', toolCalls: [wrap] },
    { content: 'Your order is placed.' },
  ];
  const session: ProviderSession = {
    providerId: 'aiwallet', model: 'm',
    chat: async (request) => {
      if (request.options?.responseFormat) {
        return answer(request, block);
      }
      const { content, toolCalls } = steps.shift()!;
      return { ...answer(request, content), message: { role: 'assistant', content, toolCalls },
        finishReason: toolCalls ? 'toolCalls' : 'stop' };
    },
  };
  const chat = useChatWith(session, wrapping, { mode: 'auto', rules: [{ tool: 'gift_wrap', effect: 'ask' }] });
  const sent = chat.send('Order Piranesi and wrap it');
  await until(() => turns().at(-1)?.tools[1]?.decide);
  chat.stop();
  await sent;
  assert.equal(turns()[0].answer, 'Ordering.');
  turns()[0].tools[0].allowAnyway?.();
  await until(() => turns()[0].answer.endsWith('Your order is placed.'));
  assert.equal(turns()[0].answer, 'Ordering.\n\nYour order is placed.');
  assert.equal(afterLastCall(), 'Your order is placed.');
});

test('a call allowed anyway takes its place after the words on its block, which the visitor made out of date',
  async () => {
    const { tools, ran } = shop();
    const block = '{"allow":false,"reason":"The visitor did not confirm the order."}';
    const chat = useChatWith(orderSession(['The check blocked the order.', 'Your order is placed.'], [block]).session,
      tools, 'auto');
    await chat.send('Is Piranesi in stock?');
    assert.equal(afterLastCall(), 'The check blocked the order.');
    turns()[0].tools[0].allowAnyway?.();
    await until(() => turns()[0].answer.endsWith('Your order is placed.'));
    assert.deepEqual(ran, ['place_order']);
    assert.equal(afterLastCall(), 'Your order is placed.');
  });

test('a Stop while a card waits ends the turn as stopped, runs nothing and keeps nothing', async () => {
  const { tools, ran } = shop();
  const chat = useChatWith(orderSession([]).session, tools, 'ask');
  const sent = chat.send('Order Piranesi');
  await card();
  chat.stop();
  await sent;
  assert.equal(turns()[0].stopped, true);
  assert.equal(turns()[0].tools[0].approval?.status, 'pending');
  assert.deepEqual(ran, []);
  assert.equal(transcript().length, 1);
});

test('a Stop while the Auto classifier answers late starts no tool, and the call that never started leaves the '
  + 'conversation', async () => {
  let verdict: ((content: string) => void) | undefined;
  const { session: ordering } = orderSession([]);
  // The classifier's answer comes after Stop, from a session that does not stop with the signal.
  const session: ProviderSession = {
    ...ordering,
    chat: (request) => (request.options?.responseFormat
      ? new Promise((resolve) => {
        verdict = (content) => resolve({ message: { role: 'assistant', content }, finishReason: 'stop', model: 'm' });
      })
      : ordering.chat(request)),
  };
  const { tools, ran } = shop();
  const chat = useChatWith(session, tools, 'auto');
  const sent = chat.send('Order Piranesi');
  await until(() => verdict);
  chat.stop();
  verdict!('{"allow":true,"reason":"The visitor asked for the order."}');
  await sent;
  await until(() => ran.length > 0);
  assert.deepEqual(ran, []);
  assert.equal(turns()[0].stopped, true);
  assert.equal(transcript().some((message) => message.role === 'assistant'), false);
});

test('a hook with no approval runs the call with no card, and the model reads no approval instructions', async () => {
  const { tools, ran } = shop();
  const { session, requests } = orderSession(['Ordered.']);
  const chat = useChatWith(session, tools);
  await chat.send('Order Piranesi');
  assert.deepEqual(ran, ['place_order']);
  assert.equal(turns()[0].tools[0].approval, undefined);
  assert.ok(!String(requests[0].messages[0].content).includes(APPROVAL_INSTRUCTIONS));
});

test('a blocked call runs once with allowAnyway, and the model\'s answer continues the turn', async () => {
  const { tools, ran } = shop();
  const block = '{"allow":false,"reason":"The visitor did not confirm the order."}';
  const chat = useChatWith(orderSession(['The check blocked the order.', 'Your order is placed.'], [block]).session,
    tools, 'auto');
  await chat.send('Is Piranesi in stock?');
  const [blocked] = turns()[0].tools;
  assert.deepEqual(blocked.approval, { status: 'blocked', reason: 'The visitor did not confirm the order.',
    title: 'Place an order' });
  assert.deepEqual(ran, []);
  blocked.allowAnyway?.();
  await new Promise((resolve) => setTimeout(resolve, 20));
  const [allowed] = turns()[0].tools;
  assert.equal(allowed.approval?.status, 'approved');
  assert.equal(allowed.allowAnyway, undefined);
  assert.equal(allowed.result, 'order 42 placed');
  assert.deepEqual(ran, ['place_order']);
  assert.equal(turns()[0].answer, 'Ordering.\n\nThe check blocked the order.\n\nYour order is placed.');
  assert.equal(turns().length, 1);
});

test('a Stop while a card waits takes decide off the card, since nothing waits for an answer', async () => {
  const { tools, ran } = shop();
  const chat = useChatWith(orderSession([]).session, tools, 'ask');
  const sent = chat.send('Order Piranesi');
  await card();
  chat.stop();
  await sent;
  assert.equal(turns().at(-1)!.tools[0]!.decide, undefined);
  assert.deepEqual(ran, []);
});

test('a failed Allow anyway keeps its turn, so the next page shows the questions the model read', async () => {
  const block = '{"allow":false,"reason":"The visitor did not confirm the order."}';
  const { session } = orderSession(['The check blocked the order.'], [block]);
  let calls = 0;
  let failed = () => {};
  const failure = new Promise<void>((resolve) => {
    failed = resolve;
  });
  // Greets, then asks for the order and answers its block, and fails the answer to the call allowed anyway.
  const greetsThenFails: ProviderSession = {
    ...session,
    chat: async (request) => {
      if (request.options?.responseFormat) {
        return session.chat(request);
      }
      calls += 1;
      if (calls === 1) {
        return answer(request, 'Hello.');
      }
      if (calls === 4) {
        failed();
        throw new Error('network down');
      }
      return session.chat(request);
    },
  };
  const { tools, ran } = shop();
  const chat = useChatWith(greetsThenFails, tools, 'auto');
  await chat.send('Hi');
  await chat.send('Is Piranesi in stock?');
  turns()[1].tools[0].allowAnyway?.();
  await failure;
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(ran, ['place_order']);
  assert.notEqual(turns()[1].failed, true);
  const kept = keptConversation({ turns: turns(), transcript: transcript(), starts: turnStarts(), busy: false });
  const next = JSON.parse(storedText({ ...kept, open: true, account: null })!) as SavedConversation;
  const asked = next.exchanges.map((exchange) => exchange.flatMap((message) => (
    message.role === 'user' ? [message.content] : [])));
  assert.deepEqual(next.turns.map(({ question }) => question), ['Hi', 'Is Piranesi in stock?']);
  assert.deepEqual(asked, [['Hi'], ['Is Piranesi in stock?']]);
});

test('Allow anyway after a Stop while the next call waited gives the model the question and the block', async () => {
  const block = '{"allow":false,"reason":"The visitor did not confirm the order."}';
  const wrap = { id: 'w1', name: 'gift_wrap', arguments: { title: 'Piranesi' } };
  const requests: ChatRequest[] = [];
  let verdicts = 0;
  // Asks for the order and its gift wrap in one answer. The classifier blocks the order and gives no verdict on the
  // wrap until the visitor stops the turn, so none of the answer's calls started.
  const session: ProviderSession = {
    providerId: 'aiwallet', model: 'm',
    chat: async (request) => {
      if (request.options?.responseFormat) {
        verdicts += 1;
        return verdicts === 1 ? answer(request, block) : new Promise<never>((_, reject) => {
          request.signal?.addEventListener('abort', () => reject(request.signal?.reason));
        });
      }
      requests.push(request);
      return requests.length === 1
        ? { message: { role: 'assistant', content: 'Ordering.', toolCalls: [ORDER, wrap] }, finishReason: 'toolCalls',
          model: 'm' }
        : answer(request, 'Your order is placed.');
    },
  };
  const { tools, ran } = shop();
  const wrapping: ToolSource = { ...tools, listTools: async () => [...await tools.listTools(),
    { name: 'gift_wrap', description: 'Wrap', inputSchema: {} }] };
  const chat = useChatWith(session, wrapping, 'auto');
  const sent = chat.send('Order Piranesi');
  await until(() => verdicts === 2);
  chat.stop();
  await sent;
  turns()[0].tools[0].allowAnyway?.();
  await until(() => turns()[0].answer.endsWith('Your order is placed.'));
  assert.deepEqual(ran, ['place_order']);
  const read = requests[1].messages;
  assert.deepEqual(read.map(({ role }) => role), ['system', 'user', 'assistant', 'tool', 'assistant', 'tool']);
  assert.equal(read[1].content, 'Order Piranesi');
  assert.deepEqual(read[2].role === 'assistant' && read[2].toolCalls?.map(({ id }) => id), ['o1']);
});
