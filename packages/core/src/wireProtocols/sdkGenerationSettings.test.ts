// The sampling, reasoning and safety settings apps send on purpose, as the SDKs send them: each request is answered,
// and the wallet receives the settings its chat format carries (maxTokens, temperature, topP, stop) and nothing of the
// settings it has no place for, which the readers list as ignored.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import Anthropic from '@anthropic-ai/sdk';
import { createAnthropic } from '@ai-sdk/anthropic';
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { createOpenAI } from '@ai-sdk/openai';
import { GoogleGenAI, HarmBlockThreshold, HarmCategory } from '@google/genai';
import { generateText } from 'ai';
import OpenAI from 'openai';
import { scriptedWallet, textReply } from './scriptedWallet.testing.ts';

const messages = [{ role: 'user' as const, content: 'Recommend a novel' }];

// The options the wallet was asked with, without those the reader leaves unset.
function optionsOf(wallet: ReturnType<typeof scriptedWallet>, index: number) {
  return JSON.parse(JSON.stringify(wallet.requests[index].options));
}

test('the OpenAI SDK sends seed, the penalties, logit_bias, reasoning_effort and verbosity, and gets its answer',
  async () => {
    const wallet = scriptedWallet(textReply('Dune'));
    const client = new OpenAI({ apiKey: 'aiwallet', fetch: wallet.fetch, maxRetries: 0 });
    const completion = await client.chat.completions.create({
      model: 'x', messages, temperature: 0.4, top_p: 0.9, max_completion_tokens: 300, stop: ['END'],
      seed: 7, frequency_penalty: 0.5, presence_penalty: 0.3, logit_bias: { 50256: -100 },
      reasoning_effort: 'low', verbosity: 'low',
    });
    assert.equal(completion.choices[0].message.content, 'Dune');
    assert.deepEqual(optionsOf(wallet, 0), { maxTokens: 300, temperature: 0.4, topP: 0.9, stop: ['END'] });
  });

test('the OpenAI SDK sends reasoning, truncation and a verbosity on the Responses API, and gets its answer',
  async () => {
    const wallet = scriptedWallet(textReply('Dune'));
    const client = new OpenAI({ apiKey: 'aiwallet', fetch: wallet.fetch, maxRetries: 0 });
    const response = await client.responses.create({
      model: 'x', input: 'Recommend a novel', temperature: 0.4, top_p: 0.9, max_output_tokens: 300,
      reasoning: { effort: 'high', summary: 'auto' }, truncation: 'auto', text: { verbosity: 'high' },
    });
    assert.equal(response.output_text, 'Dune');
    assert.deepEqual(optionsOf(wallet, 0), { maxTokens: 300, temperature: 0.4, topP: 0.9 });
  });

test('the Anthropic SDK sends thinking and top_k, and gets its answer without thinking blocks', async () => {
  const wallet = scriptedWallet(textReply('Dune'));
  const client = new Anthropic({ apiKey: 'aiwallet', fetch: wallet.fetch, maxRetries: 0 });
  const message = await client.messages.create({
    model: 'x', max_tokens: 2000, messages, top_p: 0.9, stop_sequences: ['END'], top_k: 40,
    thinking: { type: 'enabled', budget_tokens: 1024 },
  });
  assert.deepEqual(message.content.map((block) => block.type), ['text']);
  assert.deepEqual(optionsOf(wallet, 0), { maxTokens: 2000, topP: 0.9, stop: ['END'] });
});

// `speed` asks Anthropic for fast output: the answer is the same, only sooner, as with chat completions' `prediction`.
test('the Anthropic SDK and the Vercel AI SDK\'s anthropic() send speed, and get their answer', async () => {
  const wallet = scriptedWallet(...['Dune', 'Dune', 'Dune'].map((text) => textReply(text)));
  const client = new Anthropic({ apiKey: 'aiwallet', fetch: wallet.fetch, maxRetries: 0 });
  for (const speed of ['fast', 'standard'] as const) {
    const message = await client.messages.create({ model: 'x', max_tokens: 300, messages, speed });
    assert.deepEqual(message.content.map((block) => (block.type === 'text' ? block.text : '')), ['Dune']);
  }
  const anthropic = createAnthropic({ apiKey: 'aiwallet', fetch: wallet.fetch });
  const { text } = await generateText({
    model: anthropic('claude-sonnet-4-5'), prompt: 'Recommend a novel', maxOutputTokens: 300, maxRetries: 0,
    providerOptions: { anthropic: { speed: 'fast' } },
  });
  assert.equal(text, 'Dune');
  assert.deepEqual([0, 1, 2].map((index) => optionsOf(wallet, index)), Array(3).fill({ maxTokens: 300 }));
});

test('Google Gen AI sends safetySettings and the sampling and thinking settings of generationConfig', async () => {
  const wallet = scriptedWallet(textReply('Dune'));
  const client = new GoogleGenAI({ apiKey: 'aiwallet', httpOptions: { fetch: wallet.fetch } });
  const response = await client.models.generateContent({
    model: 'gemini-anything',
    contents: 'Recommend a novel',
    config: {
      temperature: 0.4, topP: 0.9, maxOutputTokens: 300, stopSequences: ['END'],
      seed: 7, topK: 40, presencePenalty: 0.3, frequencyPenalty: 0.5, thinkingConfig: { thinkingBudget: 1024 },
      safetySettings: [{
        category: HarmCategory.HARM_CATEGORY_HARASSMENT, threshold: HarmBlockThreshold.BLOCK_ONLY_HIGH,
      }],
    },
  });
  assert.equal(response.text, 'Dune');
  assert.deepEqual(optionsOf(wallet, 0), { maxTokens: 300, temperature: 0.4, topP: 0.9, stop: ['END'] });
});

// The Vercel AI SDK sends a reasoning effort to the models it knows to reason, and no sampling setting with it.
test('the Vercel AI SDK sends each provider\'s reasoning and safety settings, and every protocol answers', async () => {
  const wallet = scriptedWallet(...['Chat', 'Responses', 'Messages', 'Gemini'].map((text) => textReply(text)));
  const sent: Record<string, unknown>[] = [];
  const fetch: typeof globalThis.fetch = (input, init) => {
    sent.push(JSON.parse(String(init?.body)));
    return wallet.fetch(input, init);
  };
  const openai = createOpenAI({ apiKey: 'aiwallet', fetch });
  const anthropic = createAnthropic({ apiKey: 'aiwallet', fetch });
  const google = createGoogleGenerativeAI({ apiKey: 'aiwallet', fetch });
  const settings = { prompt: 'Recommend a novel', maxRetries: 0, maxOutputTokens: 3000 };
  const effort = { openai: { reasoningEffort: 'low' } };
  const thinking = { anthropic: { thinking: { type: 'enabled', budgetTokens: 1024 } } };
  const gemini = {
    google: {
      thinkingConfig: { thinkingBudget: 1024 },
      safetySettings: [{ category: 'HARM_CATEGORY_HARASSMENT', threshold: 'BLOCK_ONLY_HIGH' }],
    },
  };
  const answers = [
    await generateText({ ...settings, model: openai.chat('gpt-5'), providerOptions: effort }),
    await generateText({ ...settings, model: openai('gpt-5'), providerOptions: effort }),
    await generateText({ ...settings, model: anthropic('claude-sonnet-4-5'), providerOptions: thinking }),
    await generateText({ ...settings, model: google('gemini-2.5-flash'), seed: 7, topK: 40, providerOptions: gemini }),
  ];
  assert.deepEqual(answers.map((answer) => answer.text), ['Chat', 'Responses', 'Messages', 'Gemini']);
  assert.equal(sent[0].reasoning_effort, 'low');
  assert.equal((sent[1].reasoning as { effort?: string }).effort, 'low');
  assert.deepEqual(sent[2].thinking, { type: 'enabled', budget_tokens: 1024 });
  assert.deepEqual(sent[3].safetySettings, gemini.google.safetySettings);
  assert.deepEqual(sent[3].generationConfig, {
    maxOutputTokens: 3000, seed: 7, topK: 40, thinkingConfig: { thinkingBudget: 1024 },
  });
  assert.deepEqual(wallet.requests.map((request) => request.options?.maxTokens), [3000, 3000, 4024, 3000]);
});

test('the Vercel AI SDK\'s reasoningEffortUpdate on a GPT-6 model gets its answer, and the wallet hears no effort',
  async () => {
    const wallet = scriptedWallet(textReply('Hello'));
    const openai = createOpenAI({ apiKey: 'aiwallet', fetch: wallet.fetch });
    const result = await generateText({
      model: openai('gpt-6-luna'), prompt: 'Hi', providerOptions: { openai: { reasoningEffortUpdate: 'high' } },
    });
    assert.equal(result.text, 'Hello');
    assert.deepEqual(wallet.requests[0].messages, [{ role: 'user', content: 'Hi' }]);
  });

test('the OpenAI SDK sends a configuration_update that sets the reasoning effort, and gets its answer', async () => {
  const wallet = scriptedWallet(textReply('Hello'));
  const client = new OpenAI({ apiKey: 'aiwallet', fetch: wallet.fetch, maxRetries: 0 });
  const response = await client.responses.create({
    model: 'gpt-6-luna',
    input: [{ type: 'configuration_update', reasoning: { effort: 'high' } }, { role: 'user', content: 'Hi' }],
  });
  assert.equal(response.output_text, 'Hello');
});

test('the OpenAI SDK sets a JSON schema by a configuration_update, and the wallet is asked for it', async () => {
  const wallet = scriptedWallet(textReply('{"city":"Paris"}'));
  const client = new OpenAI({ apiKey: 'aiwallet', fetch: wallet.fetch, maxRetries: 0 });
  const schema = { type: 'object', properties: { city: { type: 'string' } } };
  const response = await client.responses.create({
    model: 'gpt-6-luna',
    input: [
      { type: 'configuration_update', text: { format: { type: 'json_schema', name: 'city', schema } } },
      { role: 'user', content: 'The capital of France' },
    ],
  });
  assert.equal(response.output_text, '{"city":"Paris"}');
  assert.deepEqual(optionsOf(wallet, 0), { responseFormat: { type: 'json', name: 'city', schema } });
});
