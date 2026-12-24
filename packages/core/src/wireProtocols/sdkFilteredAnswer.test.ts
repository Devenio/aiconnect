// A web account's answer that the provider's filter stopped after it wrote a tool call, read through AiConnect.fetch:
// the Vercel AI SDK, which runs the tools itself, runs none, and the OpenAI, Anthropic and Google SDKs read the reason
// of the filter in their own protocol with no call to run. OpenRouter gives Anthropic's `refusal` as `content_filter`.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import Anthropic from '@anthropic-ai/sdk';
import { createOpenAI } from '@ai-sdk/openai';
import { GoogleGenAI } from '@google/genai';
import { generateText, isStepCount, jsonSchema, tool } from 'ai';
import OpenAI from 'openai';
import { webSession } from '../webAccounts/openAiCompatibleSession.ts';
import { createWalletFetch } from './walletFetch.ts';

const ORDER_SCHEMA = { type: 'object', properties: { order: { type: 'string' } } } as const;

// The model said a sentence and wrote a whole call, then the provider's filter stopped its answer.
const FILTERED = [
  { choices: [{ delta: { content: 'Let me cancel it.' } }] },
  { choices: [{ delta: { tool_calls: [
    { index: 0, id: 'call_1', function: { name: 'cancel_order', arguments: '{"order":"A-1"}' } },
  ] } }] },
  { choices: [{ delta: {}, finish_reason: 'content_filter' }] },
];

// A fetch for the SDKs over a web account on OpenRouter that answers every request with the filtered stream.
function filteredAccount() {
  const body = FILTERED.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join('') + 'data: [DONE]\n\n';
  const session = webSession({
    providerId: 'openrouter',
    providerName: 'OpenRouter',
    model: 'openrouter/auto',
    endpoint: 'https://openrouter.test/v1/chat/completions',
    credential: async () => ({ account: 'openrouter', key: 'key-1' }),
    renew: async () => null,
    onRefused: () => undefined,
    fetch: async () => new Response(body, { headers: { 'content-type': 'text/event-stream' } }),
  });
  return createWalletFetch(async () => ({ status: 'connected', providerName: 'OpenRouter', session }));
}

test('the Vercel AI SDK runs no tool of an answer the provider\'s filter stopped', async () => {
  const ran: unknown[] = [];
  const result = await generateText({
    model: createOpenAI({ apiKey: 'aiwallet', fetch: filteredAccount() }).chat('x'),
    prompt: 'Cancel my order',
    stopWhen: isStepCount(2),
    tools: {
      cancel_order: tool({
        inputSchema: jsonSchema(ORDER_SCHEMA), execute: async (input) => String(ran.push(input)),
      }),
    },
  });
  assert.deepEqual(ran, []);
  assert.equal(result.finishReason, 'content-filter');
  assert.equal(result.text, 'Let me cancel it.');
});

test('the OpenAI, Anthropic and Google SDKs read the reason of the filter with no call', async () => {
  const chat = await new OpenAI({ apiKey: 'aiwallet', fetch: filteredAccount() }).chat.completions.create({
    model: 'x', messages: [{ role: 'user', content: 'Cancel my order' }],
    tools: [{ type: 'function', function: { name: 'cancel_order', parameters: ORDER_SCHEMA } }],
  });
  assert.equal(chat.choices[0].finish_reason, 'content_filter');
  assert.equal(chat.choices[0].message.tool_calls, undefined);

  const message = await new Anthropic({ apiKey: 'aiwallet', fetch: filteredAccount() }).messages.create({
    model: 'x', max_tokens: 64, messages: [{ role: 'user', content: 'Cancel my order' }],
    tools: [{ name: 'cancel_order', input_schema: ORDER_SCHEMA }],
  });
  assert.equal(message.stop_reason, 'refusal');
  assert.deepEqual(message.content.map((block) => block.type), ['text']);

  const gemini = await new GoogleGenAI({ apiKey: 'aiwallet', httpOptions: { fetch: filteredAccount() } })
    .models.generateContent({
      model: 'x', contents: 'Cancel my order',
      config: { tools: [{ functionDeclarations: [{ name: 'cancel_order', parametersJsonSchema: ORDER_SCHEMA }] }] },
    });
  assert.equal(gemini.candidates?.[0].finishReason, 'SAFETY');
  assert.equal(gemini.functionCalls, undefined);
});
