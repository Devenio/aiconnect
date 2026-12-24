// Each call of an answer gets an id no earlier call of the conversation used (callIds.ts): a call with no id or with a
// repeated one gets the first free `call_<n>`, the calls of one answer that repeat an id keep one id between them, and
// a provider's own new id stays as it gave it.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { withUniqueCallIds } from './callIds.ts';
import type { AssistantMessage, ChatMessage, ToolCall } from './types.ts';

const call = (id: string, title: string): ToolCall => ({ id, name: 'place_order', arguments: { title } });
const asking = (...calls: ToolCall[]): AssistantMessage => ({ role: 'assistant', content: '', toolCalls: calls });
const result = (id: string): ChatMessage => ({ role: 'tool', toolCallId: id, name: 'place_order', content: 'placed' });
const idsOf = (message: AssistantMessage) => message.toolCalls?.map(({ id }) => id);

const EARLIER: ChatMessage[] = [
  { role: 'user', content: 'Order Piranesi' }, asking(call('call_0', 'Piranesi')), result('call_0'),
];

test('an answer whose calls hold ids of their own comes back as it came', () => {
  const answer = asking(call('call_1', 'The Hobbit'), call('toolu_01', 'Dune'));
  assert.equal(withUniqueCallIds(answer, EARLIER), answer);
  const text: AssistantMessage = { role: 'assistant', content: 'Done.' };
  assert.equal(withUniqueCallIds(text, EARLIER), text);
});

test('a call that repeats an id of the conversation gets the first id neither the conversation nor the answer holds',
  () => {
    const answer = asking(call('call_0', 'The Hobbit'), call('call_1', 'Dune'));
    const unique = withUniqueCallIds(answer, EARLIER);
    assert.deepEqual(unique.toolCalls, [call('call_2', 'The Hobbit'), call('call_1', 'Dune')]);
    assert.deepEqual(idsOf(answer), ['call_0', 'call_1'], 'the answer it was given stays as it was');
  });

test('an id only a tool result holds counts as used', () => {
  const answer = asking(call('call_3', 'The Hobbit'));
  assert.deepEqual(idsOf(withUniqueCallIds(answer, [...EARLIER, result('call_3')])), ['call_1']);
});

test('calls of one answer that repeat an id keep one id between them, so the loop runs the first alone', () => {
  assert.deepEqual(idsOf(withUniqueCallIds(asking(call('c1', 'A'), call('c1', 'B')), EARLIER)), ['c1', 'c1']);
  const repeated = asking(call('call_0', 'The Hobbit'), call('call_0', 'Dune'), call('call_7', 'Emma'));
  assert.deepEqual(idsOf(withUniqueCallIds(repeated, EARLIER)), ['call_1', 'call_1', 'call_7']);
});

test('each call with no id gets an id of its own', () => {
  const answer = asking(call('', 'The Hobbit'), call('call_1', 'Dune'), call('', 'Emma'));
  assert.deepEqual(idsOf(withUniqueCallIds(answer, EARLIER)), ['call_2', 'call_1', 'call_3']);
});

test('the ids an interface shows beside the conversation are used too', () => {
  const answer = asking(call('call_0', 'The Hobbit'));
  assert.deepEqual(idsOf(withUniqueCallIds(answer, EARLIER, ['call_1', 'call_2'])), ['call_3']);
  assert.deepEqual(idsOf(withUniqueCallIds(asking(call('call_5', 'Dune')), [], ['call_5'])), ['call_0']);
});
