// A conversation 0.1.26 kept, whose answers could repeat a call id, reads back with an id of its own for each call in
// the answer, in its results and in the card of its turn (keptCallIds.ts). On fix/unique-tool-call-ids at 68acf94,
// 23 December 2026, such a conversation read back with two calls named `call_0`, which Anthropic refuses with a 400.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ChatMessage, ToolCall } from '@tensorpass/aiconnect';
import { conversationKey, readConversation } from './savedConversation.ts';
import type { ChatTurn } from './useAiChat.ts';

const SEARCH: ToolCall = { id: 'call_0', name: 'search_books', arguments: { title: 'Piranesi' } };
const ORDER: ToolCall = { id: 'call_0', name: 'place_order', arguments: { book: 7 } };
const WRAP: ToolCall = { id: 'call_1', name: 'gift_wrap', arguments: { order: 1 } };

const asking = (...toolCalls: ToolCall[]): ChatMessage => ({ role: 'assistant', content: '', toolCalls });
const result = (call: ToolCall, content: string): ChatMessage => (
  { role: 'tool', toolCallId: call.id, name: call.name, content });
const card = (call: ToolCall, text: string) => ({ call, result: text });

// Keeps `turns` and `exchanges` as 0.1.26 kept them in a tab, and reads them back as the next page does.
function readBack(turns: ChatTurn[], exchanges: ChatMessage[][]) {
  const values = new Map<string, string>();
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key),
  } as Storage;
  const key = conversationKey({ variant: 'inline', system: 'Books' });
  values.set(key, JSON.stringify({ format: 2, account: null, open: false, turns, exchanges }));
  return readConversation(key, storage)!;
}

// The ids of the calls `messages` ask for and answer, in their order.
const idsOf = (messages: ChatMessage[]) => messages.flatMap((message) => {
  if (message.role === 'assistant') {
    return (message.toolCalls ?? []).map(({ id }) => id);
  }
  return message.role === 'tool' ? [message.toolCallId] : [];
});

test('a call of a later turn that repeats an earlier turn\'s id reads back under its own, with its result and card',
  () => {
    const first = [{ role: 'user', content: 'Find Piranesi' }, asking(SEARCH), result(SEARCH, '{"book":7}'),
      { role: 'assistant', content: 'Found it.' }] as ChatMessage[];
    const second = [{ role: 'user', content: 'Order it, gift wrapped' }, asking(ORDER, WRAP),
      result(ORDER, '{"order":1}'), result(WRAP, '{"wrapped":true}'), { role: 'assistant', content: 'Done.' },
    ] as ChatMessage[];
    const turns: ChatTurn[] = [
      { question: 'Find Piranesi', answer: 'Found it.', tools: [card(SEARCH, '{"book":7}')] },
      { question: 'Order it, gift wrapped', answer: 'Done.',
        tools: [card(ORDER, '{"order":1}'), card(WRAP, '{"wrapped":true}')] },
    ];
    const read = readBack(turns, [first, second]);
    assert.deepEqual(read.exchanges[0], first, 'the first turn keeps its ids');
    assert.deepEqual(idsOf(read.exchanges.flat()), ['call_0', 'call_0', 'call_2', 'call_1', 'call_2', 'call_1']);
    assert.deepEqual(read.turns[1].tools.map(({ call }) => [call.id, call.name]),
      [['call_2', 'place_order'], ['call_1', 'gift_wrap']]);
  });

test('a turn\'s later answer that repeats its first answer\'s id reads back under its own, with its result and card',
  () => {
    const exchange = [{ role: 'user', content: 'Find Piranesi and order it' }, asking(SEARCH),
      result(SEARCH, '{"book":7}'), asking(ORDER), result(ORDER, '{"order":1}'),
      { role: 'assistant', content: 'Ordered.' }] as ChatMessage[];
    const turns: ChatTurn[] = [{ question: 'Find Piranesi and order it', answer: 'Ordered.',
      tools: [card(SEARCH, '{"book":7}'), card(ORDER, '{"order":1}')] }];
    const read = readBack(turns, [exchange]);
    assert.deepEqual(idsOf(read.exchanges[0]), ['call_0', 'call_0', 'call_1', 'call_1']);
    assert.deepEqual(read.turns[0].tools.map(({ call }) => [call.id, call.name]),
      [['call_0', 'search_books'], ['call_1', 'place_order']]);
  });
