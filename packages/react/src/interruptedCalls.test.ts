// The interrupted result each call without a result gets when the conversation is read again (interruptedCalls.ts).

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isToolError } from '@tensorpass/aiconnect';
import type { ChatMessage, ToolCall } from '@tensorpass/aiconnect';
import { INTERRUPTED_RESULT, withInterruptedResults } from './interruptedCalls.ts';
import { conversationKey, readConversation } from './savedConversation.ts';

const ORDER: ToolCall = { id: 'o1', name: 'place_order', arguments: { title: 'Piranesi' } };
const SEARCH: ToolCall = { id: 's1', name: 'search_books', arguments: { mood: 'calm' } };

const result = (call: ToolCall, content: string): ChatMessage => (
  { role: 'tool', toolCallId: call.id, name: call.name, content });

test('the interrupted result is a tool error that says the outcome is unknown', () => {
  assert.equal(isToolError(INTERRUPTED_RESULT), true);
  assert.equal(INTERRUPTED_RESULT,
    'Tool error: This action was interrupted. Its outcome is unknown; check before doing it again.');
});

test('a call with no result gets the interrupted result after the results its answer has', () => {
  const messages: ChatMessage[] = [
    { role: 'user', content: 'Order Piranesi and find a calm book' },
    { role: 'assistant', content: 'Ordering.', toolCalls: [SEARCH, ORDER] },
    result(SEARCH, '["Piranesi"]'),
  ];
  assert.deepEqual(withInterruptedResults(messages), [...messages, result(ORDER, INTERRUPTED_RESULT)]);
});

test('an earlier answer\'s missing result joins its own results, before the messages after them', () => {
  const messages: ChatMessage[] = [
    { role: 'user', content: 'Order Piranesi' },
    { role: 'assistant', content: '', toolCalls: [ORDER] },
    { role: 'user', content: 'Did it go through?' },
    { role: 'assistant', content: 'Let me check.' },
  ];
  assert.deepEqual(withInterruptedResults(messages), [
    messages[0], messages[1], result(ORDER, INTERRUPTED_RESULT), messages[2], messages[3],
  ]);
});

test('a conversation whose calls all have results is returned as it is', () => {
  const messages: ChatMessage[] = [
    { role: 'user', content: 'Order Piranesi' },
    { role: 'assistant', content: '', toolCalls: [ORDER] },
    result(ORDER, '{"order":1}'),
    { role: 'assistant', content: 'Order 1 is placed.' },
  ];
  assert.equal(withInterruptedResults(messages), messages);
});

// A conversation 0.1.26 kept: the two answers of one question both named their call `call_0`, and the page went before
// the second call's result came.
const FIND: ToolCall = { id: 'call_0', name: 'search_books', arguments: { title: 'Piranesi' } };
const BUY: ToolCall = { id: 'call_0', name: 'place_order', arguments: { book: 7 } };
const repeated: ChatMessage[] = [
  { role: 'user', content: 'Find Piranesi and order it' },
  { role: 'assistant', content: '', toolCalls: [FIND] },
  result(FIND, '{"book":7}'),
  { role: 'assistant', content: '', toolCalls: [BUY] },
];

test('a call that reuses the id of an earlier answer\'s call gets the interrupted result of its own', () => {
  assert.deepEqual(withInterruptedResults(repeated), [...repeated, result(BUY, INTERRUPTED_RESULT)]);
});

test('a conversation 0.1.26 kept with a repeated call id reads back with a result after each call, each its own',
  () => {
    const values = new Map<string, string>();
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => void values.set(key, value),
      removeItem: (key: string) => void values.delete(key),
    } as Storage;
    const key = conversationKey({ variant: 'inline', system: 'Books' });
    const turns = [{ question: 'Find Piranesi and order it', answer: '', tools: [] }];
    values.set(key, JSON.stringify({ format: 2, account: null, open: false, turns, exchanges: [repeated] }));
    const bought = { ...BUY, id: 'call_1' };
    assert.deepEqual(readConversation(key, storage)?.exchanges, [[
      ...repeated.slice(0, 3), { role: 'assistant', content: '', toolCalls: [bought] },
      result(bought, INTERRUPTED_RESULT),
    ]]);
  });
