// The ids of the tool calls AiConnect.fetch answers with. An app's AI SDK sends the whole conversation back with each
// request, so a provider that numbers the calls of each answer from `call_0` would give two calls of one conversation
// the same id: the next request then holds two calls and two results under it, which Anthropic refuses with a 400. Each
// protocol answers such a call under an id no call of the request holds, as the conversation loop does (callIds.ts).

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { scriptedWallet, toolReply } from './scriptedWallet.testing.ts';

const SEARCH = { id: 'call_0', name: 'search_books', arguments: { mood: 'calm' } };
const ORDER = { id: 'call_0', name: 'order_book', arguments: { title: 'The Hobbit' } };
const QUESTION = 'Find a calm book and order it';

// The answer to a request that already holds the call `call_0` and its result, from a provider that names its next
// call `call_0` too.
async function secondAnswer(url: string, body: Record<string, unknown>): Promise<Response> {
  const wallet = scriptedWallet(toolReply(ORDER));
  return wallet.fetch(url, { method: 'POST', body: JSON.stringify(body) });
}

test('an Anthropic answer names its call with an id no call of the request holds, whole and streamed', async () => {
  const body = {
    model: 'claude', max_tokens: 100,
    tools: [{ name: 'search_books', input_schema: { type: 'object' } },
      { name: 'order_book', input_schema: { type: 'object' } }],
    messages: [
      { role: 'user', content: QUESTION },
      { role: 'assistant',
        content: [{ type: 'tool_use', id: 'call_0', name: 'search_books', input: SEARCH.arguments }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'call_0', content: 'Gilead' }] },
    ],
  };
  const whole = await (await secondAnswer('https://api.anthropic.com/v1/messages', body)).json();
  assert.deepEqual(whole.content, [{ type: 'tool_use', id: 'call_1', name: 'order_book', input: ORDER.arguments }]);
  const streamed = await (await secondAnswer('https://api.anthropic.com/v1/messages', { ...body, stream: true })).text();
  assert.match(streamed, /"content_block":\{"type":"tool_use","id":"call_1","name":"order_book"/);
  assert.doesNotMatch(streamed, /"id":"call_0"/);
});

test('a chat completions answer names its call with an id no call of the request holds', async () => {
  const answer = await (await secondAnswer('https://api.openai.com/v1/chat/completions', {
    model: 'gpt',
    tools: [
      { type: 'function', function: { name: 'search_books' } }, { type: 'function', function: { name: 'order_book' } },
    ],
    messages: [
      { role: 'user', content: QUESTION },
      { role: 'assistant', content: null, tool_calls: [
        { id: 'call_0', type: 'function', function: { name: 'search_books', arguments: '{"mood":"calm"}' } }] },
      { role: 'tool', tool_call_id: 'call_0', content: 'Gilead' },
    ],
  })).json();
  assert.deepEqual(answer.choices[0].message.tool_calls.map((call: { id: string }) => call.id), ['call_1']);
});

test('a Responses answer names its call with an id no call of the request holds', async () => {
  const answer = await (await secondAnswer('https://api.openai.com/v1/responses', {
    model: 'gpt',
    tools: [{ type: 'function', name: 'search_books' }, { type: 'function', name: 'order_book' }],
    input: [
      { role: 'user', content: QUESTION },
      { type: 'function_call', call_id: 'call_0', name: 'search_books', arguments: '{"mood":"calm"}' },
      { type: 'function_call_output', call_id: 'call_0', output: 'Gilead' },
    ],
  })).json();
  const calls = answer.output.filter((item: { type: string }) => item.type === 'function_call');
  assert.deepEqual(calls.map((call: { call_id: string }) => call.call_id), ['call_1']);
});

test('a call whose id the request does not hold keeps it', async () => {
  const wallet = scriptedWallet(toolReply(SEARCH));
  const answer = await (await wallet.fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    body: JSON.stringify({
      model: 'claude', max_tokens: 100, tools: [{ name: 'search_books', input_schema: { type: 'object' } }],
      messages: [{ role: 'user', content: QUESTION }],
    }),
  })).json();
  assert.equal(answer.content[0].id, 'call_0');
});
