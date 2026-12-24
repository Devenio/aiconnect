// The requests the wallet does not take, as the SDKs send them: each gets a 400 in the SDK's own error, and the wallet
// is asked nothing.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import Anthropic from '@anthropic-ai/sdk';
import { ApiError, GoogleGenAI, Modality, Type } from '@google/genai';
import OpenAI from 'openai';
import { scriptedWallet, textReply } from './scriptedWallet.testing.ts';

test('Google Gen AI gets a 400 for an enum answer, and the wallet is asked nothing', async () => {
  const wallet = scriptedWallet(textReply('This review sounds positive!'));
  const client = new GoogleGenAI({ apiKey: 'aiwallet', httpOptions: { fetch: wallet.fetch } });
  const config = {
    responseMimeType: 'text/x.enum', responseSchema: { type: Type.STRING, enum: ['positive', 'negative', 'neutral'] },
  };
  await assert.rejects(
    client.models.generateContent({ model: 'x', contents: 'Is "Loved it" positive, negative or neutral?', config }),
    (error: { status?: number }) => error.status === 400,
  );
  assert.equal(wallet.requests.length, 0);
});

test('a file given by id or of another type is refused', async () => {
  const client = new OpenAI({ apiKey: 'aiwallet', fetch: scriptedWallet().fetch, maxRetries: 0 });
  await assert.rejects(client.chat.completions.create({
    model: 'x', messages: [{ role: 'user', content: [{ type: 'file', file: { file_id: 'file-1' } }] }],
  }), OpenAI.BadRequestError);
  await assert.rejects(client.chat.completions.create({
    model: 'x',
    messages: [{
      role: 'user',
      content: [{ type: 'file', file: { filename: 'a.zip', file_data: 'data:application/zip;base64,UEs' } }],
    }],
  }), OpenAI.BadRequestError);
});

test('null tool_choice is ignored and unsupported object tool_choice returns 400', async () => {
  const wallet = scriptedWallet(textReply('Chat ok'), textReply('Responses ok'), textReply('Named ok'));
  const chatRes = await wallet.fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'x', messages: [{ role: 'user', content: 'Hi' }], tool_choice: null }),
  });
  assert.equal(chatRes.status, 200);
  assert.equal(wallet.requests[0].options?.toolChoice, undefined);

  const responsesRes = await wallet.fetch('https://api.openai.com/v1/responses', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'x', input: 'Hi', tool_choice: null }),
  });
  assert.equal(responsesRes.status, 200);
  assert.equal(wallet.requests[1].options?.toolChoice, undefined);

  const client = new OpenAI({ apiKey: 'aiwallet', fetch: wallet.fetch, maxRetries: 0 });
  await client.chat.completions.create({
    model: 'x',
    messages: [{ role: 'user', content: 'Hi' }],
    tools: [{ type: 'function', function: { name: 'weather' } }],
    tool_choice: { type: 'function', function: { name: 'weather' } },
  });
  assert.deepEqual(wallet.requests[2].options?.toolChoice, { name: 'weather' });

  const badChoice = await wallet.fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      model: 'x',
      messages: [{ role: 'user', content: 'Hi' }],
      tool_choice: { type: 'allowed_tools' },
    }),
  });
  assert.equal(badChoice.status, 400);
});

test('a tool choice that names a tool the request does not declare gets a 400, and the wallet is asked nothing',
  async () => {
    const wallet = scriptedWallet(textReply('Chat'), textReply('Responses'), textReply('Anthropic'));
    const openai = new OpenAI({ apiKey: 'aiwallet', fetch: wallet.fetch, maxRetries: 0 });
    const anthropic = new Anthropic({ apiKey: 'aiwallet', fetch: wallet.fetch, maxRetries: 0 });
    const parameters = { type: 'object' as const, properties: {} };
    const messages = [{ role: 'user' as const, content: 'Find a book' }];
    const undeclared = 'The tool choice names reserve_book, which the request does not declare';
    const refused = (error: { status?: number; message?: string }) => (
      error.status === 400 && Boolean(error.message?.includes(undeclared))
    );
    await assert.rejects(openai.chat.completions.create({
      model: 'x', messages,
      tools: [{ type: 'function', function: { name: 'search_books', parameters } }],
      tool_choice: { type: 'function', function: { name: 'reserve_book' } },
    }), refused);
    await assert.rejects(openai.responses.create({
      model: 'x', input: 'Find a book',
      tools: [{ type: 'function', name: 'search_books', parameters, strict: false }],
      tool_choice: { type: 'function', name: 'reserve_book' },
    }), refused);
    await assert.rejects(anthropic.messages.create({
      model: 'x', max_tokens: 100, messages,
      tools: [{ name: 'search_books', input_schema: parameters }],
      tool_choice: { type: 'tool', name: 'reserve_book' },
    }), refused);
    assert.equal(wallet.requests.length, 0);
  });

test('a tool choice whose name is not a text gets a 400 that names the field, and the wallet is asked nothing',
  async () => {
    const wallet = scriptedWallet();
    const openai = new OpenAI({ apiKey: 'aiwallet', fetch: wallet.fetch, maxRetries: 0 });
    const anthropic = new Anthropic({ apiKey: 'aiwallet', fetch: wallet.fetch, maxRetries: 0 });
    const parameters = { type: 'object' as const, properties: {} };
    const messages = [{ role: 'user' as const, content: 'Find a book' }];
    const refused = (field: string) => (error: { status?: number; message?: string }) => (
      error.status === 400 && Boolean(error.message?.includes(`The field ${field} of the request is not a text`))
    );
    // `{ toString: null }` cannot be turned into a text at all, and `['search_books']` turns into a declared name.
    for (const name of [{ toString: null }, 7, ['search_books']] as unknown as string[]) {
      await assert.rejects(openai.chat.completions.create({
        model: 'x', messages,
        tools: [{ type: 'function', function: { name: 'search_books', parameters } }],
        tool_choice: { type: 'function', function: { name } },
      }), refused('tool_choice.function.name'));
      await assert.rejects(openai.responses.create({
        model: 'x', input: 'Find a book',
        tools: [{ type: 'function', name: 'search_books', parameters, strict: false }],
        tool_choice: { type: 'function', name },
      }), refused('tool_choice.name'));
      await assert.rejects(anthropic.messages.create({
        model: 'x', max_tokens: 100, messages,
        tools: [{ name: 'search_books', input_schema: parameters }],
        tool_choice: { type: 'tool', name },
      }), refused('tool_choice.name'));
    }
    assert.equal(wallet.requests.length, 0);
  });

test('the OpenAI SDK gets a 400 for an answer in audio, and the wallet is asked nothing', async () => {
  const wallet = scriptedWallet();
  const client = new OpenAI({ apiKey: 'aiwallet', fetch: wallet.fetch, maxRetries: 0 });
  await assert.rejects(client.chat.completions.create({
    model: 'x',
    modalities: ['text', 'audio'],
    audio: { voice: 'alloy', format: 'wav' },
    messages: [{ role: 'user', content: 'Read me the blurb' }],
  }), (error) => error instanceof OpenAI.BadRequestError && /answers in audio/.test(error.message));
  assert.equal(wallet.requests.length, 0);
});

test('Google Gen AI gets a 400 for an image or audio answer, and the wallet is asked nothing', async () => {
  const wallet = scriptedWallet();
  const client = new GoogleGenAI({ apiKey: 'aiwallet', httpOptions: { fetch: wallet.fetch } });
  for (const modality of [Modality.IMAGE, Modality.AUDIO]) {
    await assert.rejects(client.models.generateContent({
      model: 'gemini-anything',
      contents: 'Show me the cover',
      config: { responseModalities: [modality] },
    }), (error) => error instanceof ApiError && error.status === 400);
  }
  assert.equal(wallet.requests.length, 0);
});

test('a request for logprobs gets a 400 from the OpenAI and Google SDKs, and the wallet is asked nothing', async () => {
  const wallet = scriptedWallet();
  const openai = new OpenAI({ apiKey: 'aiwallet', fetch: wallet.fetch, maxRetries: 0 });
  await assert.rejects(openai.chat.completions.create({
    model: 'x', logprobs: true, top_logprobs: 3, messages: [{ role: 'user', content: 'Hi' }],
  }), (error) => error instanceof OpenAI.BadRequestError && /no token likelihoods/.test(error.message));
  await assert.rejects(openai.responses.create({
    model: 'x', input: 'Hi', include: ['message.output_text.logprobs'], top_logprobs: 3,
  }), OpenAI.BadRequestError);
  const google = new GoogleGenAI({ apiKey: 'aiwallet', httpOptions: { fetch: wallet.fetch } });
  await assert.rejects(google.models.generateContent({
    model: 'gemini-anything', contents: 'Hi', config: { responseLogprobs: true, logprobs: 3 },
  }), (error) => (error as { status?: number }).status === 400);
  assert.equal(wallet.requests.length, 0);
});

test('a tool choice whose type, mode or allowed tool is not a text gets a 400 that names the field', async () => {
  const wallet = scriptedWallet();
  const openai = new OpenAI({ apiKey: 'aiwallet', fetch: wallet.fetch, maxRetries: 0 });
  const parameters = { type: 'object' as const, properties: {} };
  const chat = (choice: unknown) => openai.chat.completions.create({
    model: 'x', messages: [{ role: 'user', content: 'Hi' }],
    tools: [{ type: 'function', function: { name: 'look', parameters } }],
    tool_choice: choice as OpenAI.Chat.ChatCompletionToolChoiceOption,
  });
  const responses = (choice: unknown) => openai.responses.create({
    model: 'x', input: 'Hi', tools: [{ type: 'function', name: 'look', parameters, strict: false }],
    tool_choice: choice as OpenAI.Responses.ResponseCreateParams['tool_choice'],
  });
  const chatAllowed = (mode: unknown, tool: unknown) => chat({
    type: 'allowed_tools', allowed_tools: { mode, tools: [tool] },
  });
  const responsesAllowed = (mode: unknown, tool: unknown) => responses({ type: 'allowed_tools', mode, tools: [tool] });
  // A value with no toString threw a TypeError where a refusal quoted it, a 500 the SDK sent three times.
  for (const value of [{ toString: null }, 7, ['look']]) {
    const cases: [() => Promise<unknown>, string][] = [
      [() => chat({ type: value }), 'tool_choice.type'],
      [() => chatAllowed(value, { type: 'function', function: { name: 'look' } }), 'allowed_tools.mode'],
      [() => chatAllowed('auto', { type: value, function: { name: 'look' } }), 'allowed_tools.tools.type'],
      [() => chatAllowed('auto', { type: 'function', function: { name: value } }), 'allowed_tools.tools.function.name'],
      [() => responses({ type: value, name: 'look' }), 'tool_choice.type'],
      [() => responsesAllowed(value, { type: 'function', name: 'look' }), 'tool_choice.mode'],
      [() => responsesAllowed('auto', { type: value, name: 'look' }), 'tool_choice.tools.type'],
      [() => responsesAllowed('auto', { type: 'function', name: value }), 'tool_choice.tools.name'],
    ];
    for (const [asked, field] of cases) {
      const refused = `The field ${field} of the request is not a text`;
      const named = (error: unknown) => error instanceof OpenAI.BadRequestError && error.message.includes(refused);
      await assert.rejects(asked(), named, `${field} ${JSON.stringify(value)}`);
    }
  }
  assert.equal(wallet.requests.length, 0);
});

test('a field no reader lists gets a 400 naming it in each SDK, and a field a reader ignores gets none', async () => {
  const wallet = scriptedWallet(textReply('Chat'), textReply('Responses'), textReply('Messages'), textReply('Gemini'));
  const openai = new OpenAI({ apiKey: 'aiwallet', fetch: wallet.fetch, maxRetries: 0 });
  const anthropic = new Anthropic({ apiKey: 'aiwallet', fetch: wallet.fetch, maxRetries: 0 });
  const google = new GoogleGenAI({ apiKey: 'aiwallet', httpOptions: { fetch: wallet.fetch } });
  const messages = [{ role: 'user' as const, content: 'Hi' }];
  const named = (field: string) => (error: unknown) => (error as { status?: number }).status === 400
    && (error as Error).message.includes(`AI Wallet does not take the field ${field}`);

  await assert.rejects(openai.chat.completions.create({ model: 'x', messages, top_logprobs: 3 }),
    named('top_logprobs'));
  await assert.rejects(openai.chat.completions.create({
    model: 'x', messages, audio: { voice: 'alloy', format: 'wav' },
  }), named('audio'));
  await assert.rejects(openai.responses.create({ model: 'x', input: 'Hi', background: true }), named('background'));
  await assert.rejects(openai.responses.create({ model: 'x', input: 'Hi', previous_response_id: 'resp_1' }),
    named('previous_response_id'));
  await assert.rejects(openai.responses.create({ model: 'x', input: 'Hi', conversation: 'conv_1' }),
    named('conversation'));
  await assert.rejects(anthropic.messages.create({ model: 'x', max_tokens: 100, messages, container: 'container_1' }),
    named('container'));
  await assert.rejects(google.models.generateContent({ model: 'x', contents: 'Hi', config: { cachedContent: 'c/1' } }),
    named('cachedContent'));
  await assert.rejects(google.models.generateContent({
    model: 'x',
    contents: 'Hi',
    config: { speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Kore' } } } },
  }), named('generationConfig.speechConfig'));
  assert.equal(wallet.requests.length, 0);

  const tagged = { metadata: { order: '42' }, store: false, service_tier: 'auto' as const, prompt_cache_key: 'shop' };
  assert.equal((await openai.chat.completions.create({ model: 'x', messages, user: 'u1', ...tagged })).choices[0]
    .message.content, 'Chat');
  assert.equal((await openai.responses.create({ model: 'x', input: 'Hi', safety_identifier: 'u1', ...tagged }))
    .output_text, 'Responses');
  const message = await anthropic.messages.create({
    model: 'x', max_tokens: 100, messages, metadata: { user_id: 'u1' }, service_tier: 'auto',
  });
  assert.deepEqual(message.content.map((block) => (block.type === 'text' ? block.text : '')), ['Messages']);
  const store = await google.models.generateContent({ model: 'x', contents: 'Hi', config: { store: false } });
  assert.equal(store.text, 'Gemini');
  assert.equal(wallet.requests.length, 4);
});

test('an unknown field of a configuration_update gets a 400 that names it, before the wallet is asked', async () => {
  const wallet = scriptedWallet(textReply('Hello'));
  const client = new OpenAI({ apiKey: 'aiwallet', fetch: wallet.fetch, maxRetries: 0 });
  const update = { type: 'configuration_update' as const, instructions: 'Answer in French' };
  await assert.rejects(
    client.responses.create({ model: 'gpt-6-luna', input: [update, { role: 'user', content: 'Hi' }] }),
    (error: { status?: number; message: string }) => error.status === 400
      && error.message.includes('AI Wallet does not take the field configuration_update.instructions'),
  );
  assert.equal(wallet.requests.length, 0);
});
