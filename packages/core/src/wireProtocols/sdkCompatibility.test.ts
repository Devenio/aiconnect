// The AI SDKs a site already uses, each given AiConnect.fetch as its fetch: their requests reach the wallet in its chat
// format, and the wallet's answers reach them as their provider writes them, streamed or whole, with tools and errors.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import Anthropic from '@anthropic-ai/sdk';
import { createAnthropic } from '@ai-sdk/anthropic';
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { createOpenAI } from '@ai-sdk/openai';
import { ApiError, GoogleGenAI } from '@google/genai';
import { ChatOpenAI } from '@langchain/openai';
import { generateText, jsonSchema, Output, stepCountIs, streamText, tool } from 'ai';
import OpenAI from 'openai';
import type { ToolCall } from '../types.ts';
import { WalletRequestError } from '../walletProvider.ts';
import { ANSWERING, scriptedWallet, textReply, toolReply } from './scriptedWallet.testing.ts';
import type { Reply } from './scriptedWallet.testing.ts';

const WEATHER_SCHEMA = { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] };
const weatherCall: ToolCall = { id: 'call_1', name: 'weather', arguments: { city: 'Paris' } };

test('the OpenAI SDK streams chat completions with the usage it asks for', async () => {
  const wallet = scriptedWallet(textReply('Hello there'));
  const client = new OpenAI({ apiKey: 'aiwallet', fetch: wallet.fetch, maxRetries: 0 });
  const stream = await client.chat.completions.create({
    model: 'gpt-anything',
    messages: [{ role: 'system', content: 'Be brief' }, { role: 'user', content: 'Hi' }],
    stream: true,
    stream_options: { include_usage: true },
    temperature: 0.2,
  });
  let text = '';
  let usage;
  for await (const chunk of stream) {
    text += chunk.choices[0]?.delta.content ?? '';
    usage = chunk.usage ?? usage;
  }
  assert.equal(text, 'Hello there');
  assert.equal(usage?.prompt_tokens, 12);
  assert.deepEqual(wallet.requests[0].messages, [
    { role: 'system', content: 'Be brief' }, { role: 'user', content: 'Hi' },
  ]);
  assert.equal(wallet.requests[0].options?.temperature, 0.2);
});

test('the OpenAI SDK runs a tool round trip on chat completions', async () => {
  const wallet = scriptedWallet(toolReply(weatherCall), textReply('Sunny in Paris'));
  const client = new OpenAI({ apiKey: 'aiwallet', fetch: wallet.fetch, maxRetries: 0 });
  const tools = [{ type: 'function' as const, function: { name: 'weather', parameters: WEATHER_SCHEMA } }];
  const messages: OpenAI.ChatCompletionMessageParam[] = [{ role: 'user', content: 'Weather in Paris?' }];
  const first = await client.chat.completions.create({ model: 'x', messages, tools, tool_choice: 'required' });
  const call = first.choices[0].message.tool_calls![0];
  assert.equal(first.choices[0].finish_reason, 'tool_calls');
  assert.equal(call.type === 'function' && call.function.arguments, '{"city":"Paris"}');
  messages.push(first.choices[0].message, { role: 'tool', tool_call_id: call.id, content: '22 degrees' });
  const second = await client.chat.completions.create({ model: 'x', messages, tools });
  assert.equal(second.choices[0].message.content, 'Sunny in Paris');
  assert.equal(wallet.requests[0].options?.toolChoice, 'required');
  assert.deepEqual(wallet.requests[1].messages.at(-1), {
    role: 'tool', toolCallId: 'call_1', name: 'weather', content: '22 degrees',
  });
});

test('an answer OpenAI refused reaches the model with its words when chat completions send it back', async () => {
  const wallet = scriptedWallet(textReply('Here is another way'));
  const client = new OpenAI({ apiKey: 'aiwallet', fetch: wallet.fetch, maxRetries: 0 });
  // A refused answer as OpenAI's own servers write it, kept in the conversation an app sends next.
  const refused: OpenAI.ChatCompletionMessage = { role: 'assistant', content: null, refusal: 'I cannot do that.' };
  await client.chat.completions.create({
    model: 'x',
    messages: [{ role: 'user', content: 'Hi' }, refused, { role: 'user', content: 'Why not?' }],
  });
  assert.deepEqual(wallet.requests[0].messages[1], { role: 'assistant', content: 'I cannot do that.' });
});

test('the OpenAI SDK streams the Responses protocol with structured output', async () => {
  const wallet = scriptedWallet(textReply('{"city":"Paris"}'));
  const client = new OpenAI({ apiKey: 'aiwallet', fetch: wallet.fetch, maxRetries: 0 });
  const stream = client.responses.stream({
    model: 'x',
    instructions: 'Answer in JSON',
    input: 'Where?',
    text: { format: { type: 'json_schema', name: 'place', schema: WEATHER_SCHEMA, strict: true } },
  });
  const final = await stream.finalResponse();
  assert.equal(final.output_text, '{"city":"Paris"}');
  assert.equal(final.usage?.output_tokens, 5);
  assert.deepEqual(wallet.requests[0].options?.responseFormat, {
    type: 'json', name: 'place', schema: WEATHER_SCHEMA, strict: true,
  });
});

test('the OpenAI SDK streams each tool call in a chunk of its own, after the model that answers', async () => {
  const wallet = scriptedWallet(toolReply(weatherCall, { ...weatherCall, id: 'call_2', arguments: { city: 'Rome' } }));
  const client = new OpenAI({ apiKey: 'aiwallet', fetch: wallet.fetch, maxRetries: 0 });
  const stream = await client.chat.completions.create({
    model: 'x', messages: [{ role: 'user', content: 'Paris and Rome?' }], stream: true,
  });
  const chunks = [];
  for await (const chunk of stream) {
    chunks.push(chunk);
  }
  assert.equal(chunks[0].model, ANSWERING.model);
  const calls = chunks.flatMap((chunk) => chunk.choices[0]?.delta.tool_calls ?? []);
  assert.deepEqual(calls.map((call) => [call.index, call.id]), [[0, 'call_1'], [1, 'call_2']]);
  assert.equal(chunks.filter((chunk) => chunk.choices[0]?.delta.tool_calls).length, 2);
});

test('a stream the wallet answers without naming who answers fails', async () => {
  const wallet = scriptedWallet({ ...textReply('Hello'), unnamed: true });
  const client = new OpenAI({ apiKey: 'aiwallet', fetch: wallet.fetch, maxRetries: 0 });
  await assert.rejects(
    client.chat.completions.create({ model: 'x', messages: [{ role: 'user', content: 'Hi' }], stream: true }),
    (error) => error instanceof OpenAI.InternalServerError && /without naming/.test(error.message),
  );
});

test('a wallet error before any text becomes the SDK error of its status', async () => {
  const wallet = scriptedWallet({ error: new WalletRequestError('Mistral answered 429: slow down', 429) });
  const client = new OpenAI({ apiKey: 'aiwallet', fetch: wallet.fetch, maxRetries: 0 });
  await assert.rejects(
    client.chat.completions.create({ model: 'x', messages: [{ role: 'user', content: 'Hi' }] }),
    (error) => error instanceof OpenAI.RateLimitError && /slow down/.test(error.message),
  );
});

test('aborting the SDK stops the wallet answer', async () => {
  const wallet = scriptedWallet({ texts: ['Once upon'], hang: true });
  const client = new OpenAI({ apiKey: 'aiwallet', fetch: wallet.fetch, maxRetries: 0 });
  const controller = new AbortController();
  const stream = await client.chat.completions.create(
    { model: 'x', messages: [{ role: 'user', content: 'A story' }], stream: true },
    { signal: controller.signal },
  );
  let text = '';
  for await (const chunk of stream) {
    text += chunk.choices[0]?.delta.content ?? '';
    if (text) {
      controller.abort();
    }
  }
  assert.equal(text, 'Once upon');
  assert.equal(wallet.requests[0].signal?.aborted, true);
});

test('an endpoint the wallet does not answer is a not found error', async () => {
  const client = new OpenAI({ apiKey: 'aiwallet', fetch: scriptedWallet().fetch, maxRetries: 0 });
  await assert.rejects(client.embeddings.create({ model: 'x', input: 'Hi' }), OpenAI.NotFoundError);
});

test('the Anthropic SDK streams text and tool use with images in the request', async () => {
  const reply = textReply('A cat. Checking the weather.');
  reply.response = { ...reply.response!, message: { ...reply.response!.message, toolCalls: [weatherCall] } };
  reply.response.finishReason = 'toolCalls';
  const wallet = scriptedWallet(reply);
  const client = new Anthropic({ apiKey: 'aiwallet', fetch: wallet.fetch, maxRetries: 0 });
  const image = { type: 'base64' as const, media_type: 'image/png' as const, data: 'iVBORw0K' };
  const message = await client.messages.stream({
    model: 'claude-anything',
    max_tokens: 1000,
    system: 'You see images',
    messages: [{ role: 'user', content: [{ type: 'image', source: image }, { type: 'text', text: 'What is it?' }] }],
    tools: [{ name: 'weather', input_schema: WEATHER_SCHEMA as Anthropic.Tool.InputSchema }],
  }).finalMessage();
  assert.equal(message.stop_reason, 'tool_use');
  // The protocol names the model when the answer starts: the one the wallet names before the text.
  assert.equal(message.model, ANSWERING.model);
  assert.deepEqual(message.content.map((block) => block.type), ['text', 'tool_use']);
  assert.deepEqual(message.content[1].type === 'tool_use' && message.content[1].input, { city: 'Paris' });
  assert.equal(message.usage.output_tokens, 5);
  assert.deepEqual(wallet.requests[0].messages[1], {
    role: 'user',
    content: [{ type: 'image', url: 'data:image/png;base64,iVBORw0K' }, { type: 'text', text: 'What is it?' }],
  });
});

test('the Anthropic SDK reads a tool result turn and a whole answer', async () => {
  const wallet = scriptedWallet(textReply('Sunny'));
  const client = new Anthropic({ apiKey: 'aiwallet', fetch: wallet.fetch, maxRetries: 0 });
  const message = await client.messages.create({
    model: 'x',
    max_tokens: 100,
    messages: [
      { role: 'user', content: 'Weather?' },
      { role: 'assistant', content: [{ type: 'tool_use', id: 'call_1', name: 'weather', input: { city: 'Paris' } }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'call_1', content: '22 degrees' }] },
    ],
  });
  assert.deepEqual(message.content, [{ type: 'text', text: 'Sunny' }]);
  assert.deepEqual(wallet.requests[0].messages[2], {
    role: 'tool', toolCallId: 'call_1', name: 'weather', content: '22 degrees',
  });
  assert.equal(wallet.requests[0].options?.maxTokens, 100);
});

// A reply whose provider counted no tokens, which the chat format allows.
function uncounted(reply: Reply): Reply {
  const response = { ...reply.response! };
  delete response.usage;
  return { ...reply, response };
}

test('the Anthropic SDK reads an answer its provider counted no tokens for, streamed and whole', async () => {
  const wallet = scriptedWallet(uncounted(textReply('Hello there')), uncounted(textReply('Hello again')));
  const client = new Anthropic({ apiKey: 'aiwallet', fetch: wallet.fetch, maxRetries: 0 });
  const ask = { model: 'x', max_tokens: 100, messages: [{ role: 'user' as const, content: 'Hi' }] };
  const streamed = await client.messages.stream(ask).finalMessage();
  assert.deepEqual(streamed.content, [{ type: 'text', text: 'Hello there' }]);
  assert.equal(streamed.usage.output_tokens, 0);
  const whole = await client.messages.create(ask);
  assert.deepEqual(whole.content, [{ type: 'text', text: 'Hello again' }]);
  assert.deepEqual(whole.usage, { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0 });
});

test('the Vercel AI SDK reads an Anthropic answer its provider counted no tokens for', async () => {
  const wallet = scriptedWallet(uncounted(textReply('Hello there')), uncounted(textReply('Hello again')));
  const anthropic = createAnthropic({ apiKey: 'aiwallet', fetch: wallet.fetch });
  const whole = await generateText({ model: anthropic('claude-anything'), prompt: 'Hi', maxRetries: 0 });
  assert.equal(whole.text, 'Hello there');
  const errors: unknown[] = [];
  const streamed = streamText({
    model: anthropic('claude-anything'), prompt: 'Hi', maxRetries: 0, onError: ({ error }) => errors.push(error),
  });
  assert.equal(await streamed.text, 'Hello again');
  assert.equal(await streamed.finishReason, 'stop');
  assert.deepEqual(errors, []);
});

// A site's instructions given as several system messages stay apart whichever provider the AI SDK writes for, as they
// already do through chat completions, where each is a message of its own.
test('the Vercel AI SDK keeps a site\'s system instructions apart through anthropic() and google()', async () => {
  const instructions = [
    { role: 'system' as const, content: 'Answer in French.' },
    { role: 'system' as const, content: 'Keep it under 20 words.' },
  ];
  const models = [
    (fetch: typeof globalThis.fetch) => createAnthropic({ apiKey: 'aiwallet', fetch })('claude-anything'),
    (fetch: typeof globalThis.fetch) => createGoogleGenerativeAI({ apiKey: 'aiwallet', fetch })('gemini-anything'),
  ];
  for (const model of models) {
    const wallet = scriptedWallet(textReply('Bonjour'));
    await generateText({ model: model(wallet.fetch), instructions, prompt: 'Hi', maxRetries: 0 });
    assert.deepEqual(wallet.requests[0].messages[0], {
      role: 'system', content: 'Answer in French.\n\nKeep it under 20 words.',
    });
  }
});

test('the OpenAI SDK keeps the text parts of a system or developer message apart, as Anthropic\'s blocks', async () => {
  const texts = ['Answer in French.', 'Keep it short.'];
  const system = texts.map((text) => ({ type: 'text' as const, text }));
  const developer = texts.map((text) => ({ type: 'input_text' as const, text }));
  const runs = [
    (client: OpenAI) => client.chat.completions.create({ model: 'gpt-anything', messages: [
      { role: 'system', content: system }, { role: 'user', content: 'Hi' }] }),
    (client: OpenAI) => client.responses.create({ model: 'gpt-anything', input: [
      { role: 'developer', content: developer }, { role: 'user', content: 'Hi' }] }),
  ];
  for (const run of runs) {
    const wallet = scriptedWallet(textReply('Bonjour'));
    await run(new OpenAI({ apiKey: 'aiwallet', fetch: wallet.fetch, maxRetries: 0 }));
    assert.deepEqual(wallet.requests[0].messages[0], { role: 'system', content: texts.join('\n\n') });
  }
});

// The provider sends the first system message as Anthropic's `system` field, and each later one among the messages.
test('a system message the Vercel AI SDK sends to Anthropic after the first reaches the wallet as one', async () => {
  const wallet = scriptedWallet(textReply('Hello'));
  const anthropic = createAnthropic({ apiKey: 'aiwallet', fetch: wallet.fetch });
  const messages = [
    { role: 'system' as const, content: 'You are the bookshop assistant.' },
    { role: 'user' as const, content: 'Hi' },
    { role: 'assistant' as const, content: 'Hello!' },
    { role: 'system' as const, content: 'The visitor is signed in. Never quote member prices.' },
    { role: 'user' as const, content: 'How much is Gilead?' },
  ];
  await generateText({ model: anthropic('claude-anything'), maxRetries: 0, allowSystemInMessages: true, messages });
  assert.deepEqual(wallet.requests[0].messages, messages);
});

test('Google Gen AI streams content and runs a function call round trip', async () => {
  const wallet = scriptedWallet(textReply('Bonjour'), toolReply(weatherCall));
  const client = new GoogleGenAI({ apiKey: 'aiwallet', httpOptions: { fetch: wallet.fetch } });
  let text = '';
  const stream = await client.models.generateContentStream({ model: 'gemini-anything', contents: 'Say hello' });
  for await (const chunk of stream) {
    text += chunk.text ?? '';
  }
  assert.equal(text, 'Bonjour');
  const declarations = [{ name: 'weather', parametersJsonSchema: WEATHER_SCHEMA }];
  const result = await client.models.generateContent({
    model: 'x', contents: 'Weather in Paris?', config: { tools: [{ functionDeclarations: declarations }] },
  });
  assert.deepEqual(result.functionCalls?.[0].args, { city: 'Paris' });
  assert.equal(result.usageMetadata?.promptTokenCount, 12);
  assert.deepEqual(wallet.requests[1].tools, [{ name: 'weather', description: '', inputSchema: WEATHER_SCHEMA }]);
});

// A chat of the SDK keeps each streamed answer in its history and sends it with the next message, so the wallet reads
// the whole exchange: the earlier question, then the answer as one assistant message.
test('a Google Gen AI chat keeps a streamed answer in the history it sends with the next message', async () => {
  const wallet = scriptedWallet(textReply('Dune costs 12 EUR.'), textReply('Yes, in stock.'));
  const client = new GoogleGenAI({ apiKey: 'aiwallet', httpOptions: { fetch: wallet.fetch } });
  const chat = client.chats.create({ model: 'gemini-anything' });
  let text = '';
  for await (const chunk of await chat.sendMessageStream({ message: 'How much is Dune?' })) {
    text += chunk.text ?? '';
  }
  assert.equal(text, 'Dune costs 12 EUR.');
  const next = await chat.sendMessage({ message: 'Is it in stock?' });
  assert.equal(next.text, 'Yes, in stock.');
  assert.deepEqual(wallet.requests[1].messages, [
    { role: 'user', content: 'How much is Dune?' },
    { role: 'assistant', content: 'Dune costs 12 EUR.' },
    { role: 'user', content: 'Is it in stock?' },
  ]);
});

// The stream opened with the first text, so the failure comes as an event of the stream, which the SDK raises as
// the error of its status where a stream that breaks gives it no status or message.
test('a wallet failure once Gemini\'s stream began becomes Google Gen AI\'s error of its status', async () => {
  const failure = new WalletRequestError('Gemini answered 503: the model is overloaded', 503);
  const wallet = scriptedWallet({ texts: ['Bon'], failure });
  const client = new GoogleGenAI({ apiKey: 'aiwallet', httpOptions: { fetch: wallet.fetch } });
  const stream = await client.models.generateContentStream({ model: 'gemini-anything', contents: 'Say hello' });
  let text = '';
  await assert.rejects(
    (async () => {
      for await (const chunk of stream) {
        text += chunk.text ?? '';
      }
    })(),
    (error) => error instanceof ApiError && error.status === 503 && /overloaded/.test(error.message),
  );
  assert.equal(text, 'Bon');
});

test('the Vercel AI SDK runs its tool loop on the Responses protocol', async () => {
  const wallet = scriptedWallet(toolReply(weatherCall), textReply('It is sunny in Paris'));
  const openai = createOpenAI({ apiKey: 'aiwallet', fetch: wallet.fetch });
  const weather = tool({
    description: 'Weather of a city',
    inputSchema: jsonSchema<{ city: string }>(WEATHER_SCHEMA),
    execute: async ({ city }) => `22 degrees in ${city}`,
  });
  const result = streamText({
    model: openai('gpt-anything'), prompt: 'Weather?', tools: { weather }, stopWhen: stepCountIs(3),
  });
  assert.equal(await result.text, 'It is sunny in Paris');
  assert.deepEqual(wallet.requests[1].messages.at(-1), {
    role: 'tool', toolCallId: 'call_1', name: 'weather', content: '22 degrees in Paris',
  });
});

test('the Vercel AI SDK reads structured output from chat completions', async () => {
  const wallet = scriptedWallet(textReply('{"city":"Paris"}'));
  const openai = createOpenAI({ apiKey: 'aiwallet', fetch: wallet.fetch });
  const result = await generateText({
    model: openai.chat('gpt-anything'),
    prompt: 'Where?',
    output: Output.object({ schema: jsonSchema<{ city: string }>(WEATHER_SCHEMA) }),
  });
  assert.deepEqual(result.output, { city: 'Paris' });
  assert.equal(wallet.requests[0].options?.responseFormat?.type, 'json');
});

test('the Vercel AI SDK streams through its Anthropic and Google providers', async () => {
  const wallet = scriptedWallet(textReply('From Claude'), textReply('From Gemini'));
  const anthropic = createAnthropic({ apiKey: 'aiwallet', fetch: wallet.fetch });
  const google = createGoogleGenerativeAI({ apiKey: 'aiwallet', fetch: wallet.fetch });
  const claude = streamText({ model: anthropic('claude-anything'), prompt: 'Hi' });
  assert.equal(await claude.text, 'From Claude');
  assert.equal((await claude.usage).outputTokens, 5);
  const gemini = streamText({ model: google('gemini-anything'), prompt: 'Hi' });
  assert.equal(await gemini.text, 'From Gemini');
});

test('LangChain binds tools to ChatOpenAI', async () => {
  const wallet = scriptedWallet(toolReply(weatherCall), textReply('Hello from LangChain'));
  const model = new ChatOpenAI({ apiKey: 'aiwallet', model: 'gpt-anything', configuration: { fetch: wallet.fetch } });
  const withTools = model.bindTools([{
    type: 'function', function: { name: 'weather', description: 'Weather', parameters: WEATHER_SCHEMA },
  }]);
  const called = await withTools.invoke('Weather in Paris?');
  assert.deepEqual(called.tool_calls?.[0].args, { city: 'Paris' });
  const answered = await model.invoke('Hello');
  assert.equal(answered.content, 'Hello from LangChain');
});

const PDF_URL = 'data:application/pdf;base64,JVBERi0xLjQK';
const pdfPart = (name: string) => ({ type: 'file', url: PDF_URL, name });

test('the OpenAI SDK sends a PDF as a file part on chat completions and on Responses', async () => {
  const wallet = scriptedWallet(textReply('Read'), textReply('Read'));
  const client = new OpenAI({ apiKey: 'aiwallet', fetch: wallet.fetch, maxRetries: 0 });
  await client.chat.completions.create({
    model: 'x',
    messages: [{ role: 'user', content: [{ type: 'file', file: { filename: 'menu.pdf', file_data: PDF_URL } }] }],
  });
  await client.responses.create({
    model: 'x',
    input: [{ role: 'user', content: [{ type: 'input_file', filename: 'menu.pdf', file_data: PDF_URL }] }],
  });
  assert.deepEqual(wallet.requests[0].messages[0], { role: 'user', content: [pdfPart('menu.pdf')] });
  assert.deepEqual(wallet.requests[1].messages[0], { role: 'user', content: [pdfPart('menu.pdf')] });
});

test('the Anthropic SDK sends a PDF and a plain text document', async () => {
  const wallet = scriptedWallet(textReply('Read'));
  const client = new Anthropic({ apiKey: 'aiwallet', fetch: wallet.fetch, maxRetries: 0 });
  await client.messages.create({
    model: 'x',
    max_tokens: 100,
    messages: [{
      role: 'user',
      content: [
        {
          type: 'document',
          title: 'menu.pdf',
          source: { type: 'base64', media_type: 'application/pdf', data: 'JVBERi0xLjQK' },
        },
        { type: 'document', title: 'notes.txt', source: { type: 'text', media_type: 'text/plain', data: 'שלום' } },
      ],
    }],
  });
  assert.deepEqual(wallet.requests[0].messages[0], {
    role: 'user',
    content: [pdfPart('menu.pdf'), { type: 'file', name: 'notes.txt', url: 'data:text/plain;base64,16nXnNeV150=' }],
  });
});

test('the Anthropic SDK\'s tool result marked as an error reaches the model as a tool error', async () => {
  const wallet = scriptedWallet(textReply('Atlantis is not a city I know'));
  const client = new Anthropic({ apiKey: 'aiwallet', fetch: wallet.fetch, maxRetries: 0 });
  await client.messages.create({
    model: 'x',
    max_tokens: 100,
    messages: [
      { role: 'user', content: 'Weather in Atlantis?' },
      {
        role: 'assistant',
        content: [{ type: 'tool_use', id: 'call_1', name: 'weather', input: { city: 'Atlantis' } }],
      },
      {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: 'call_1', content: 'City not found', is_error: true }],
      },
    ],
  });
  assert.deepEqual(wallet.requests[0].messages.at(-1), {
    role: 'tool', toolCallId: 'call_1', name: 'weather', content: 'Tool error: City not found',
  });
});

test('a tool that throws in the Vercel AI SDK\'s Anthropic loop reaches the model as a tool error', async () => {
  const wallet = scriptedWallet(toolReply(weatherCall), textReply('Paris is not available'));
  const anthropic = createAnthropic({ apiKey: 'aiwallet', fetch: wallet.fetch });
  const weather = tool({
    description: 'Weather of a city',
    inputSchema: jsonSchema<{ city: string }>({ type: 'object', properties: { city: { type: 'string' } } }),
    execute: async (): Promise<string> => {
      throw new Error('The weather service is down');
    },
  });
  await generateText({
    model: anthropic('claude-anything'), prompt: 'Weather?', tools: { weather }, stopWhen: stepCountIs(3),
  });
  const result = wallet.requests[1].messages.at(-1);
  assert.equal(result?.role, 'tool');
  assert.match(result.role === 'tool' ? result.content : '', /^Tool error: .*The weather service is down/);
});

test('a tool that throws in the Vercel AI SDK\'s Google loop reaches the model as a tool error', async () => {
  const wallet = scriptedWallet(toolReply(weatherCall), textReply('Paris is not available'));
  const google = createGoogleGenerativeAI({ apiKey: 'aiwallet', fetch: wallet.fetch });
  const weather = tool({
    description: 'Weather of a city',
    inputSchema: jsonSchema<{ city: string }>({ type: 'object', properties: { city: { type: 'string' } } }),
    execute: async (): Promise<string> => {
      throw new Error('The weather service is down');
    },
  });
  await generateText({
    model: google('gemini-anything'), prompt: 'Weather?', tools: { weather }, stopWhen: stepCountIs(3),
  });
  const result = wallet.requests[1].messages.at(-1);
  assert.equal(result?.role, 'tool');
  assert.match(result.role === 'tool' ? result.content : '', /^Tool error: .*The weather service is down/);
});

test('Google Gen AI sends a PDF inline', async () => {
  const wallet = scriptedWallet(textReply('Read'));
  const client = new GoogleGenAI({ apiKey: 'aiwallet', httpOptions: { fetch: wallet.fetch } });
  const result = await client.models.generateContent({
    model: 'x',
    contents: [{ role: 'user', parts: [{ inlineData: { mimeType: 'application/pdf', data: 'JVBERi0xLjQK' } }] }],
  });
  assert.equal(result.text, 'Read');
  assert.deepEqual(wallet.requests[0].messages[0], { role: 'user', content: [pdfPart('attachment')] });
});

// The provider enforces one call at a time: the readers pass the option to the wallet and the answer on as it is.
test('one tool call at a time is asked of the wallet in each protocol, and the answer comes back whole', async () => {
  const cart = (): Reply => toolReply(
    { id: 'c1', name: 'create_cart', arguments: {} },
    { id: 'c2', name: 'add_to_cart', arguments: { book: 'Piranesi' } },
  );
  const wallet = scriptedWallet(cart(), cart(), cart(), cart());
  const names = ['create_cart', 'add_to_cart'];
  const parameters = { type: 'object', properties: {} };
  const openai = new OpenAI({ apiKey: 'aiwallet', fetch: wallet.fetch, maxRetries: 0 });
  const anthropic = new Anthropic({ apiKey: 'aiwallet', fetch: wallet.fetch, maxRetries: 0 });
  const question = 'Buy Piranesi';

  const chat = await openai.chat.completions.create({
    model: 'x', messages: [{ role: 'user', content: question }], parallel_tool_calls: false,
    tools: names.map((name) => ({ type: 'function' as const, function: { name, parameters } })),
  });
  assert.deepEqual(chat.choices[0].message.tool_calls?.map((call) => call.id), ['c1', 'c2']);
  assert.equal(chat.choices[0].finish_reason, 'tool_calls');

  const responses = await openai.responses.create({
    model: 'x', input: question, parallel_tool_calls: false,
    tools: names.map((name) => ({ type: 'function' as const, name, parameters, strict: false })),
  });
  const callIds = responses.output.flatMap((item) => (item.type === 'function_call' ? [item.call_id] : []));
  assert.deepEqual(callIds, ['c1', 'c2']);

  const message = await anthropic.messages.create({
    model: 'x', max_tokens: 100, messages: [{ role: 'user', content: question }],
    tool_choice: { type: 'auto', disable_parallel_tool_use: true },
    tools: names.map((name) => ({ name, input_schema: { type: 'object' as const, properties: {} } })),
  });
  assert.deepEqual(message.content.flatMap((block) => (block.type === 'tool_use' ? [block.id] : [])), ['c1', 'c2']);

  await openai.chat.completions.create({
    model: 'x', messages: [{ role: 'user', content: question }],
    tools: names.map((name) => ({ type: 'function' as const, function: { name, parameters } })),
  });
  const asked = wallet.requests.map((request) => request.options?.parallelToolCalls);
  assert.deepEqual(asked, [false, false, false, undefined]);
});

test('allowed_tools offers the model only the functions it names', async () => {
  const wallet = scriptedWallet(textReply('Several'), textReply('One'), textReply('Responses'));
  const parameters = { type: 'object', properties: {} };
  const tools = [
    { type: 'function' as const, function: { name: 'search_books', parameters } },
    { type: 'function' as const, function: { name: 'reserve_book', parameters } },
  ];
  const client = new OpenAI({ apiKey: 'aiwallet', fetch: wallet.fetch, maxRetries: 0 });
  await client.chat.completions.create({
    model: 'x',
    messages: [{ role: 'user', content: 'Find a book' }],
    tools,
    tool_choice: {
      type: 'allowed_tools',
      allowed_tools: {
        mode: 'auto',
        tools: [
          { type: 'function', function: { name: 'search_books' } },
          { type: 'function', function: { name: 'reserve_book' } },
        ],
      },
    },
  });
  assert.deepEqual(wallet.requests[0].tools?.map((tool) => tool.name), ['search_books', 'reserve_book']);
  assert.equal(wallet.requests[0].options?.toolChoice, 'auto');

  await client.chat.completions.create({
    model: 'x',
    messages: [{ role: 'user', content: 'Find a book' }],
    tools,
    tool_choice: {
      type: 'allowed_tools',
      allowed_tools: { mode: 'required', tools: [{ type: 'function', function: { name: 'reserve_book' } }] },
    },
  });
  assert.deepEqual(wallet.requests[1].tools?.map((tool) => tool.name), ['reserve_book']);
  assert.deepEqual(wallet.requests[1].options?.toolChoice, { name: 'reserve_book' });

  await client.responses.create({
    model: 'x',
    input: 'Find a book',
    tools: [
      { type: 'function', name: 'search_books', parameters },
      { type: 'function', name: 'reserve_book', parameters },
    ],
    tool_choice: {
      type: 'allowed_tools',
      mode: 'required',
      tools: [
        { type: 'function', name: 'search_books' },
        { type: 'function', name: 'reserve_book' },
      ],
    },
  });
  assert.deepEqual(wallet.requests[2].tools?.map((tool) => tool.name), ['search_books', 'reserve_book']);
  assert.equal(wallet.requests[2].options?.toolChoice, 'required');
});
