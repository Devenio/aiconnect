// The Anthropic SDK's toolRunner, given AiConnect.fetch as its fetch. It keeps the conversation in a message thread,
// which the wallet does not keep, so its requests that continue the thread are refused as a thread Anthropic lost,
// and the SDK sends the whole conversation again (anthropicMessages.ts).

import assert from 'node:assert/strict';
import { test } from 'node:test';
import Anthropic from '@anthropic-ai/sdk';
import type { ToolCall } from '../types.ts';
import { scriptedWallet, textReply, toolReply } from './scriptedWallet.testing.ts';

const WEATHER_SCHEMA = { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] };
const weatherCall: ToolCall = { id: 'call_1', name: 'weather', arguments: { city: 'Paris' } };

test('the Anthropic SDK\'s toolRunner runs two tool calls, streamed and whole, on its default thread', async () => {
  for (const stream of [false, true]) {
    const rome: ToolCall = { id: 'call_2', name: 'weather', arguments: { city: 'Rome' } };
    const wallet = scriptedWallet(toolReply(weatherCall), toolReply(rome), textReply('Sunny in both'));
    const client = new Anthropic({ apiKey: 'aiwallet', fetch: wallet.fetch, maxRetries: 0 });
    const runner = client.beta.messages.toolRunner({
      model: 'x',
      max_tokens: 100,
      stream,
      messages: [{ role: 'user', content: 'Weather in Paris and Rome?' }],
      tools: [{
        name: 'weather',
        input_schema: WEATHER_SCHEMA as Anthropic.Tool.InputSchema,
        run: (input: { city: string }) => `22 degrees in ${input.city}`,
      }],
    });
    const final = await runner.runUntilDone();
    assert.deepEqual(final.content, [{ type: 'text', text: 'Sunny in both' }], `stream: ${stream}`);
    // The requests that continued the thread were refused before the wallet, which answered each step once.
    assert.equal(wallet.requests.length, 3);
    assert.deepEqual(wallet.requests[2].messages.map((message) => message.role), [
      'user', 'assistant', 'tool', 'assistant', 'tool',
    ]);
  }
});
