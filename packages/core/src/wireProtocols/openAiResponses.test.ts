// The Responses protocol as the Vercel AI SDK's openai() models speak it, through the real @ai-sdk/openai. With its
// store option on, the default, the SDK names the text of an earlier answer by an item_reference to its message id
// for a model it does not count as reasoning, such as gpt-4o-mini.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createOpenAI } from '@ai-sdk/openai';
import {
  APICallError, convertToModelMessages, defaultSettingsMiddleware, generateText, jsonSchema, readUIMessageStream,
  stepCountIs, StreamProviderError, streamText, tool, wrapLanguageModel,
} from 'ai';
import type { ModelMessage, UIMessage } from 'ai';
import type { ConnectedState } from '../connectionState.ts';
import type { ChatRequest, ChatResponse, ProviderSession, ToolCall } from '../types.ts';
import { WalletRequestError } from '../walletProvider.ts';
import { createOpenAiResponses } from './openAiResponses.ts';
import { createWalletFetch } from './walletFetch.ts';

interface Reply {
  texts: string[];
  response?: ChatResponse;
  toolCalls?: ToolCall[];
  // Fails once its texts streamed, as a provider that stops in the middle of an answer does.
  failure?: Error;
}

const USAGE = { inputTokens: 12, outputTokens: 5, cachedInputTokens: 2 };
const MODEL = 'gpt-4o-mini';

function textReply(text: string, toolCalls?: ToolCall[]): Reply {
  const message = { role: 'assistant' as const, content: text, toolCalls };
  const finishReason = toolCalls ? 'toolCalls' as const : 'stop' as const;
  return { texts: [text], response: { message, finishReason, model: 'claude-sonnet-5-5', usage: USAGE } };
}

// An answer that streams its texts and stays open until the SDK stops it.
function cutReply(...texts: string[]): Reply {
  return { texts };
}

function hang(signal?: AbortSignal): Promise<never> {
  return new Promise((_resolve, reject) => signal?.addEventListener('abort', () => reject(signal.reason)));
}

// A connection whose wallet takes images in tool results and whose model reads them.
const TAKES_TOOL_IMAGES = { toolImages: true, reads: { image: true, pdf: true } };

// A wallet behind one AiConnect fetch that answers each chat with the next scripted reply. It records what the wallet
// was asked and the input items the SDK sent, so a test can tell that the SDK named an answer by reference. `link`
// is what the connection says beyond its session.
function linkedWallet(link: Partial<ConnectedState>, ...replies: Reply[]) {
  const requests: ChatRequest[] = [];
  const inputs: { type?: string }[][] = [];
  const session: ProviderSession = {
    providerId: 'aiwallet',
    model: '',
    chat: async (request) => {
      requests.push(request);
      const reply = replies.shift()!;
      request.onStart?.({ providerName: 'Claude', model: 'claude-sonnet-5-5' });
      reply.texts.forEach((text) => request.onText?.(text));
      if (reply.failure) {
        throw reply.failure;
      }
      return reply.response ?? hang(request.signal);
    },
  };
  const connected: ConnectedState = { status: 'connected', providerName: 'Claude', session, ...link };
  const walletFetch = createWalletFetch(async () => connected);
  const fetch: typeof walletFetch = async (input, init) => {
    inputs.push(JSON.parse(String(init?.body)).input);
    return walletFetch(input, init);
  };
  return { requests, inputs, openai: createOpenAI({ apiKey: 'aiwallet', fetch }) };
}

function scriptedWallet(...replies: Reply[]) {
  return linkedWallet(TAKES_TOOL_IMAGES, ...replies);
}

const weatherCall: ToolCall = { id: 'call_1', name: 'weather', arguments: { city: 'Paris' } };

const weather = tool({
  description: 'Weather of a city',
  inputSchema: jsonSchema<{ city: string }>({ type: 'object', properties: { city: { type: 'string' } } }),
  execute: async ({ city }) => `22 degrees in ${city}`,
});

function referenced(inputs: { type?: string }[]): number {
  return inputs.filter((item) => item.type === 'item_reference').length;
}

async function firstExchange(wallet: ReturnType<typeof scriptedWallet>): Promise<ModelMessage[]> {
  const first = await generateText({ model: wallet.openai(MODEL), prompt: 'Hi', maxRetries: 0 });
  return [{ role: 'user', content: 'Hi' }, ...first.response.messages, { role: 'user', content: 'Where is Paris?' }];
}

test('the Vercel AI SDK asks a second question with gpt-4o-mini, naming the first answer by reference', async () => {
  const wallet = scriptedWallet(textReply('Hello there'), textReply('Paris is in France'));
  const messages = await firstExchange(wallet);
  const second = await generateText({ model: wallet.openai(MODEL), messages, maxRetries: 0 });
  assert.equal(second.text, 'Paris is in France');
  assert.equal(referenced(wallet.inputs[1]), 1);
  assert.deepEqual(wallet.requests[1].messages, [
    { role: 'user', content: 'Hi' },
    { role: 'assistant', content: 'Hello there' },
    { role: 'user', content: 'Where is Paris?' },
  ]);
});

// What useChat holds after Stop: the message read from the UI stream, whose text part keeps the message id.
async function stoppedAnswer(wallet: ReturnType<typeof scriptedWallet>): Promise<UIMessage> {
  const controller = new AbortController();
  const result = streamText({ model: wallet.openai(MODEL), prompt: 'A story', abortSignal: controller.signal });
  let last: UIMessage | undefined;
  for await (const message of readUIMessageStream({ stream: result.toUIMessageStream() })) {
    last = message;
    if (message.parts.some((part) => part.type === 'text' && part.text === 'Once upon a time')) {
      controller.abort();
    }
  }
  return last!;
}

test('a question asked after Stop names the answer cut short, which the fetch kept as it streamed', async () => {
  const wallet = scriptedWallet(cutReply('Once upon', ' a time'), textReply('The end'));
  const stopped = await stoppedAnswer(wallet);
  const messages = await convertToModelMessages([
    { role: 'user', parts: [{ type: 'text', text: 'A story' }] },
    stopped,
    { role: 'user', parts: [{ type: 'text', text: 'Finish it' }] },
  ]);
  const next = await generateText({ model: wallet.openai(MODEL), messages, maxRetries: 0 });
  assert.equal(next.text, 'The end');
  assert.equal(referenced(wallet.inputs[1]), 1);
  assert.deepEqual(wallet.requests[1].messages[1], { role: 'assistant', content: 'Once upon a time' });
  assert.equal(wallet.requests[0].signal?.aborted, true);
});

test('a tool loop keeps the text the model wrote before its tool call', async () => {
  const wallet = scriptedWallet(textReply('Let me check.', [weatherCall]), textReply('It is sunny in Paris'));
  const result = streamText({
    model: wallet.openai(MODEL), prompt: 'Weather?', tools: { weather }, stopWhen: stepCountIs(3), maxRetries: 0,
  });
  assert.equal(await result.text, 'It is sunny in Paris');
  assert.equal(referenced(wallet.inputs[1]), 1);
  assert.deepEqual(wallet.requests[1].messages.slice(1), [
    { role: 'assistant', content: 'Let me check.', toolCalls: [weatherCall] },
    { role: 'tool', toolCallId: 'call_1', name: 'weather', content: '22 degrees in Paris' },
  ]);
});

test('a chat restored after a reload is refused unless the site sets store: false', async () => {
  const messages = await firstExchange(scriptedWallet(textReply('Hello there')));
  // A new page: a new AiConnect, whose fetch never saw the first answer.
  const reloaded = scriptedWallet(textReply('Paris is in France'));
  await assert.rejects(
    generateText({ model: reloaded.openai(MODEL), messages, maxRetries: 0 }),
    (error) => APICallError.isInstance(error) && error.statusCode === 400
      && /item_reference to msg_.*providerOptions: \{ openai: \{ store: false \} \}/.test(error.message),
  );
  const model = wrapLanguageModel({
    model: reloaded.openai(MODEL),
    middleware: defaultSettingsMiddleware({ settings: { providerOptions: { openai: { store: false } } } }),
  });
  const answered = await generateText({ model, messages, maxRetries: 0 });
  assert.equal(answered.text, 'Paris is in France');
  assert.equal(referenced(reloaded.inputs[1]), 0);
  assert.deepEqual(reloaded.requests[0].messages[1], { role: 'assistant', content: 'Hello there' });
});

test('a conversation stored by the provider is refused, as previous_response_id is', async () => {
  const wallet = scriptedWallet();
  const stored = [
    [{ conversation: 'conv_1' }, 'conversation'],
    [{ previousResponseId: 'resp_1' }, 'previous_response_id'],
  ] as const;
  for (const [openai, field] of stored) {
    await assert.rejects(
      generateText({ model: wallet.openai(MODEL), prompt: 'Hi', providerOptions: { openai }, maxRetries: 0 }),
      (error) => APICallError.isInstance(error) && error.statusCode === 400
        && error.message === `AI Wallet does not take the field ${field}`,
    );
  }
  assert.equal(wallet.requests.length, 0);
});

test('a request for logprobs is refused with a 400, since the answer would come back without them', async () => {
  const wallet = scriptedWallet();
  const providerOptions = { openai: { logprobs: 3 } };
  await assert.rejects(
    generateText({ model: wallet.openai(MODEL), prompt: 'Hi', providerOptions, maxRetries: 0 }),
    (error) => APICallError.isInstance(error) && error.statusCode === 400 && /token likelihoods/.test(error.message),
  );
  assert.equal(wallet.requests.length, 0);
});

test('a prompt stored by OpenAI is refused, since the model would answer without its instructions', () => {
  const url = new URL('https://api.openai.com/v1/responses');
  assert.throws(() => createOpenAiResponses().read({ input: 'Hi', prompt: { id: 'pmpt_1' } }, url), {
    status: 400, message: 'AI Wallet does not take the field prompt',
  });
});

test('the fetch keeps the 256 messages it last wrote or read', async () => {
  const wallet = scriptedWallet(...Array.from({ length: 258 }, (_, index) => textReply(`Answer ${index}`)));
  const answers = [];
  for (let index = 0; index < 257; index += 1) {
    answers.push(await generateText({ model: wallet.openai(MODEL), prompt: 'Hi', maxRetries: 0 }));
  }
  const ask = (index: number) => generateText({
    model: wallet.openai(MODEL),
    messages: [...answers[index].response.messages, { role: 'user', content: 'And?' }],
    maxRetries: 0,
  });
  await assert.rejects(ask(0), (error) => APICallError.isInstance(error) && error.statusCode === 400);
  assert.equal((await ask(1)).text, 'Answer 257');
});

test('an allowed_tools choice offers the named functions, and one the request does not declare is refused', () => {
  const responses = createOpenAiResponses();
  const url = new URL('https://api.openai.com/v1/responses');
  const read = (listed: string[]) => responses.read({
    input: 'Find me a book',
    tools: ['search', 'reserve'].map((name) => ({ type: 'function', name })),
    tool_choice: { type: 'allowed_tools', mode: 'required', tools: listed.map((name) => ({ type: 'function', name })) },
  }, url).request;
  assert.deepEqual(read(['reserve']).options?.toolChoice, { name: 'reserve' });
  assert.deepEqual(read(['reserve']).tools?.map((tool) => tool.name), ['reserve']);
  assert.throws(() => read(['cancel']), {
    status: 400, message: 'The allowed tools name cancel, which the request does not declare',
  });
  assert.throws(() => responses.read({
    input: 'Find me a book',
    tool_choice: { type: 'allowed_tools', mode: 'auto', tools: [{ type: 'mcp', server_label: 'deepwiki' }] },
  }, url), { status: 400, message: 'AI Wallet does not take mcp tools in allowed_tools' });
});

test('a tool choice word OpenAI does not take is refused with a 400 that names it, where the wallet got it', () => {
  const responses = createOpenAiResponses();
  const url = new URL('https://api.openai.com/v1/responses');
  const read = (toolChoice: unknown) => responses.read({
    input: 'Find me a book', tools: [{ type: 'function', name: 'search' }], tool_choice: toolChoice,
  }, url).request.options?.toolChoice;
  for (const word of ['auto', 'none', 'required']) {
    assert.equal(read(word), word);
  }
  for (const word of ['any', 'requried', 'constructor']) {
    const refusal = { status: 400, message: `AI Wallet does not take the ${word} tool choice` };
    assert.throws(() => read(word), refusal, word);
  }
});

// A screenshot tool whose result the model reads as an image, as toModelOutput writes it for the Responses protocol.
const screenshot = tool({
  description: 'A screenshot of the page',
  inputSchema: jsonSchema<Record<string, never>>({ type: 'object', properties: {} }),
  execute: async () => 'iVBORw0KGgo=',
  toModelOutput: ({ output }) => ({
    type: 'content',
    value: [
      { type: 'text', text: 'The page' },
      { type: 'file', mediaType: 'image/png', data: { type: 'data', data: output } },
    ],
  }),
});

const shotCall: ToolCall = { id: 'call_2', name: 'screenshot', arguments: {} };

const askScreenshot = (wallet: ReturnType<typeof scriptedWallet>) => generateText({
  model: wallet.openai(MODEL), prompt: 'What is on the page?', tools: { screenshot }, stopWhen: stepCountIs(2),
  maxRetries: 0,
});

test('a tool result holding an image reaches the model as its text and its image', async () => {
  const wallet = scriptedWallet(textReply('', [shotCall]), textReply('A login form'));
  const result = await askScreenshot(wallet);
  assert.equal(result.text, 'A login form');
  assert.deepEqual(wallet.requests[1].messages.at(-1), {
    role: 'tool', toolCallId: 'call_2', name: 'screenshot',
    content: [{ type: 'text', text: 'The page' }, { type: 'image', url: 'data:image/png;base64,iVBORw0KGgo=' }],
  });
});

test('a tool result holding an image is refused with a 400 where the wallet or the model takes none', async () => {
  const links: [Partial<ConnectedState>, RegExp][] = [
    [{ reads: { image: true, pdf: true } }, /Claude cannot take the images .* this connection carries text only/],
    [{ toolImages: true, reads: { image: false, pdf: false } }, /the model .* reads no images/],
    [{ toolImages: true }, /the model .* reads no images, or does not say it does/],
  ];
  for (const [link, message] of links) {
    const wallet = linkedWallet(link, textReply('', [shotCall]));
    await assert.rejects(askScreenshot(wallet), (error) => APICallError.isInstance(error)
      && error.statusCode === 400 && message.test(error.message)
      && /"code":"tool_images_unsupported"/.test(error.responseBody ?? ''));
    const output = wallet.inputs[1].find((item) => item.type === 'function_call_output') as { output: unknown[] };
    assert.deepEqual(output.output.map((part) => (part as { type: string }).type), ['input_text', 'input_image']);
    assert.equal(wallet.requests.length, 1);
  }
});

test('a function_call_output\'s text items reach the model an item to a line, so `42` and `17` stay apart', () => {
  const input = [
    { role: 'user', content: 'How many orders?' },
    { type: 'function_call', call_id: 'call_1', name: 'orders', arguments: '{}' },
    {
      type: 'function_call_output',
      call_id: 'call_1',
      output: [{ type: 'input_text', text: 'open orders: 42' }, { type: 'input_text', text: 'closed orders: 17' }],
    },
  ];
  const url = new URL('https://api.openai.com/v1/responses');
  const { request } = createOpenAiResponses().read({ input, store: false }, url);
  assert.deepEqual(request.messages.at(-1), {
    role: 'tool', toolCallId: 'call_1', name: 'orders', content: 'open orders: 42\nclosed orders: 17',
  });
});

test('the text items of a system or developer message reach the model as paragraphs, not run together', () => {
  const url = new URL('https://api.openai.com/v1/responses');
  for (const role of ['system', 'developer']) {
    const content = [{ type: 'input_text', text: 'Answer in French.' }, { type: 'input_text', text: 'Keep it short.' }];
    const input = [{ role, content }, { role: 'user', content: 'Hi' }];
    const { request } = createOpenAiResponses().read({ input, store: false }, url);
    assert.deepEqual(request.messages[0], { role: 'system', content: 'Answer in French.\n\nKeep it short.' }, role);
  }
});

// Each event of OpenAI's Responses stream has a sequence number, the error event too. The Vercel AI SDK refuses an
// error event without one, and gave a TypeValidationError in place of the failure.
test('a failure after the stream began takes the next sequence number, and the Vercel AI SDK reads it', async () => {
  const failure = new WalletRequestError('Claude stopped in the middle of the answer', 502);
  const { openai } = scriptedWallet({ texts: ['Once ', 'upon'], failure });
  const errors: unknown[] = [];
  const result = streamText({
    model: openai(MODEL), prompt: 'A story', includeRawChunks: true,
    onError: ({ error }) => {
      errors.push(error);
    },
  });
  const sequences: unknown[] = [];
  for await (const part of result.fullStream) {
    if (part.type === 'raw') {
      sequences.push((part.rawValue as { sequence_number?: unknown }).sequence_number);
    }
  }
  assert.deepEqual(sequences, [0, 1, 2, 3, 4, 5]);
  const [error] = errors;
  assert.ok(StreamProviderError.isInstance(error));
  assert.equal(error.message, 'Claude stopped in the middle of the answer');
});

test('a text format other than text, json_object or json_schema is refused with a 400', () => {
  const formatOf = (format: unknown) => (
    createOpenAiResponses().read({ input: 'Hi', text: { format } }, new URL('https://api.openai.com/v1/responses'))
      .request.options?.responseFormat
  );
  assert.equal(formatOf({ type: 'text' }), undefined);
  assert.deepEqual(formatOf({ type: 'json_object' }), { type: 'json' });
  const schema = { type: 'object', properties: { city: { type: 'string' } } };
  assert.deepEqual(formatOf({ type: 'json_schema', name: 'city', schema, strict: true }),
    { type: 'json', name: 'city', schema, strict: true });
  for (const format of [{ type: 'xml' }, 'json', [], {}, { type: 7 }, { type: { toString: null } }]) {
    assert.throws(() => formatOf(format), { status: 400 }, JSON.stringify(format));
  }
  assert.throws(() => formatOf({ type: 'xml' }), {
    status: 400, message: 'AI Wallet does not take the xml response format',
  });
  assert.throws(() => formatOf({ type: { toString: null } }), {
    status: 400, message: 'The field text.format.type of the request is not a text',
  });
});

test('the last configuration_update that sets a text format decides the format of the answer', () => {
  const url = new URL('https://api.openai.com/v1/responses');
  const formatOf = (updates: Record<string, unknown>[], format?: unknown) => {
    const items = updates.map((update) => ({ type: 'configuration_update', ...update }));
    const input = [...items, { role: 'user', content: 'Hi' }];
    const { request } = createOpenAiResponses().read({ input, text: { format } }, url);
    assert.deepEqual(request.messages, [{ role: 'user', content: 'Hi' }]);
    return request.options?.responseFormat;
  };
  const schema = { type: 'object', properties: { city: { type: 'string' } } };
  const city = { type: 'json_schema', name: 'city', schema };
  const asked = { type: 'json', name: 'city', schema, strict: undefined };
  const effort = { reasoning: { effort: 'high' } };
  assert.deepEqual(formatOf([{ text: { format: city } }]), asked);
  assert.deepEqual(formatOf([{ id: 'cu_1', ...effort, text: { format: city } }]), asked);
  assert.deepEqual(formatOf([{ text: { format: city } }, effort]), asked);
  assert.deepEqual(formatOf([{ text: null }], city), asked);
  assert.deepEqual(formatOf([{ text: { format: city } }], { type: 'text' }), asked);
  assert.equal(formatOf([{ text: { format: city } }, { text: { format: { type: 'text' } } }]), undefined);
  assert.equal(formatOf([{ text: { format: { type: 'text' } } }], city), undefined);
  assert.throws(() => formatOf([{ text: { format: { type: 'xml' } } }]), {
    status: 400, message: 'AI Wallet does not take the xml response format',
  });
});

test('a json_schema text format without its schema is refused with a 400 that names the field', () => {
  const schema = { type: 'object', properties: { city: { type: 'string' } } };
  const refusal = { status: 400, message: 'The field text.format.schema of the request is not an object' };
  // The last one is the shape of the chat completions API, whose schema sits inside `json_schema`.
  for (const format of [{}, { schema: null }, { schema: 'city' }, { schema: [] }, { json_schema: { schema } }]) {
    const body = { input: 'Hi', text: { format: { type: 'json_schema', name: 'city', ...format } } };
    const read = () => createOpenAiResponses().read(body, new URL('https://api.openai.com/v1/responses'));
    assert.throws(read, refusal, JSON.stringify(format));
  }
});
