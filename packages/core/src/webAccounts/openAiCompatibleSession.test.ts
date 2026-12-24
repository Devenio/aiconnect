// The chat session of a web account against a played provider: the request it sends, the answer it streams, the
// tool calls it reads, the refusals and their codes, the renewal after a 401, a stream that breaks, and the end of
// a call whose provider sends no byte for 5 minutes.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runConversation } from '../toolLoop.ts';
import type { ChatStart, ToolSource } from '../types.ts';
import { webSession } from './openAiCompatibleSession.ts';
import type { HttpFetch, WebSessionConfig } from './openAiCompatibleSession.ts';
import { PROVIDER_SILENCE_MS } from './providerSilence.ts';
import type { WebCredential } from './webAccountStore.ts';

interface Call {
  url: string;
  headers: Headers;
  body: Record<string, unknown>;
}

function stream(events: unknown[]): Response {
  const text = events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('') + 'data: [DONE]\n\n';
  return new Response(text, { headers: { 'content-type': 'text/event-stream' } });
}

// Answers each call with the next reply, and keeps what each call sent.
function played(replies: Response[]): { fetch: HttpFetch; calls: Call[] } {
  const calls: Call[] = [];
  return {
    calls,
    fetch: async (url, init) => {
      calls.push({ url, headers: new Headers(init.headers), body: JSON.parse(String(init.body)) });
      return replies.shift()!;
    },
  };
}

function config(fetch: HttpFetch, overrides: Partial<WebSessionConfig> = {}): WebSessionConfig {
  return {
    providerId: 'openrouter',
    providerName: 'OpenRouter',
    model: 'openrouter/auto',
    endpoint: 'https://openrouter.test/v1/chat/completions',
    credential: async () => ({ account: 'openrouter', key: 'key-1' }),
    renew: async () => null,
    onRefused: () => undefined,
    fetch,
    ...overrides,
  };
}

const TEXT_ANSWER = [
  { model: 'vendor/model-a', choices: [{ delta: { content: 'Read ' } }] },
  { choices: [{ delta: { content: 'Piranesi.' }, finish_reason: 'stop' }] },
  { choices: [], usage: { prompt_tokens: 12, completion_tokens: 3, prompt_tokens_details: { cached_tokens: 2 } } },
];

test('a chat streams its text after naming who answers, and returns the whole answer with its usage', async () => {
  const { fetch, calls } = played([stream(TEXT_ANSWER)]);
  const events: string[] = [];
  const response = await webSession(config(fetch)).chat({
    messages: [{ role: 'system', content: 'Be brief' }, { role: 'user', content: 'A calm book' }],
    options: { maxTokens: 50, toolChoice: { name: 'search' }, responseFormat: { type: 'json' } },
    onStart: (start: ChatStart) => events.push(`start ${start.providerName} ${start.model}`),
    onText: (delta) => events.push(delta),
  });
  assert.deepEqual(events, ['start OpenRouter vendor/model-a', 'Read ', 'Piranesi.']);
  assert.deepEqual(response, {
    message: { role: 'assistant', content: 'Read Piranesi.' },
    finishReason: 'stop',
    model: 'vendor/model-a',
    usage: { inputTokens: 12, outputTokens: 3, cachedInputTokens: 2 },
  });
  assert.equal(calls[0].headers.get('authorization'), 'Bearer key-1');
  assert.equal(calls[0].body.model, 'openrouter/auto');
  assert.equal(calls[0].body.stream, true);
  assert.equal(calls[0].body.max_tokens, 50);
  assert.deepEqual(calls[0].body.tool_choice, { type: 'function', function: { name: 'search' } });
  assert.deepEqual(calls[0].body.response_format, { type: 'json_object' });
});

const TOOL_CALL = [
  { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', function: { name: 'search', arguments: '' } }] } }] },
  { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '{"q":"ca' } }] } }] },
  {
    choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'lm"}' } }] }, finish_reason: 'tool_calls' }],
  },
];

test('the conversation loop runs a tool the account asks for, then streams its final answer', async () => {
  const { fetch, calls } = played([stream(TOOL_CALL), stream(TEXT_ANSWER)]);
  const tools: ToolSource = {
    listTools: async () => [{ name: 'search', description: 'Search the books', inputSchema: { type: 'object' } }],
    callTool: async (name, args) => `${name} found Piranesi for ${String(args.q)}`,
  };
  let streamed = '';
  const added = await runConversation({
    session: webSession(config(fetch)), tools, messages: [{ role: 'user', content: 'A calm book' }],
    onText: (delta) => {
      streamed += delta;
    },
  });
  assert.deepEqual(added[0], {
    role: 'assistant', content: '', toolCalls: [{ id: 'call_1', name: 'search', arguments: { q: 'calm' } }],
  });
  assert.deepEqual(added[1], {
    role: 'tool', toolCallId: 'call_1', name: 'search', content: 'search found Piranesi for calm',
  });
  assert.equal(streamed, 'Read Piranesi.');
  const second = calls[1].body.messages as Record<string, unknown>[];
  assert.deepEqual(second.at(-2), {
    role: 'assistant', content: null,
    tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'search', arguments: '{"q":"calm"}' } }],
  });
  assert.deepEqual(second.at(-1), { role: 'tool', tool_call_id: 'call_1', content: 'search found Piranesi for calm' });
  assert.equal((calls[0].body.tools as unknown[]).length, 1);
});

test('one tool call at a time sends parallel_tool_calls with the tools, and never without them', async () => {
  const { fetch, calls } = played([stream(TEXT_ANSWER), stream(TEXT_ANSWER)]);
  const session = webSession(config(fetch));
  const tools = [{ name: 'search', description: 'Search the books', inputSchema: { type: 'object' } }];
  const messages = [{ role: 'user' as const, content: 'A calm book' }];
  await session.chat({ messages, tools, options: { parallelToolCalls: false } });
  await session.chat({ messages, options: { parallelToolCalls: false } });
  assert.equal(calls[0].body.parallel_tool_calls, false);
  assert.equal(Object.hasOwn(calls[1].body, 'parallel_tool_calls'), false);
});

// A tool source that keeps the calls it ran.
function searchTools(): ToolSource & { ran: unknown[] } {
  const ran: unknown[] = [];
  return {
    ran,
    listTools: async () => [{ name: 'search', description: 'Search the books', inputSchema: { type: 'object' } }],
    callTool: async (name, args) => {
      ran.push({ name, args });
      return 'found';
    },
  };
}

const INTERRUPTED = { status: 502, code: 'answer_interrupted' };

test('a tool result\'s text stays in its tool message, and its images follow the tool messages', async () => {
  const { fetch, calls } = played([stream(TEXT_ANSWER)]);
  const cover = { type: 'image' as const, url: 'data:image/webp;base64,UklGRg' };
  await webSession(config(fetch)).chat({ messages: [
    { role: 'user', content: 'Covers of Piranesi and Circe' },
    { role: 'assistant', content: '', toolCalls: [
      { id: 'c1', name: 'cover', arguments: { title: 'Piranesi' } },
      { id: 'c2', name: 'cover', arguments: { title: 'Circe' } },
    ] },
    { role: 'tool', toolCallId: 'c1', name: 'cover', content: [
      { type: 'text', text: '<tool-result-s>\nPiranesi' }, cover, { type: 'text', text: 'blue\n</tool-result-s>' },
    ] },
    { role: 'tool', toolCallId: 'c2', name: 'cover', content: 'No cover for Circe' },
    { role: 'assistant', content: 'Here they are.' },
  ] });
  const messages = calls[0].body.messages as Record<string, unknown>[];
  assert.deepEqual(messages.slice(2), [
    { role: 'tool', tool_call_id: 'c1', content: '<tool-result-s>\nPiranesi\nblue\n</tool-result-s>' },
    { role: 'tool', tool_call_id: 'c2', content: 'No cover for Circe' },
    { role: 'user', content: [
      { type: 'text', text: 'The images the tool cover returned (c1):' },
      { type: 'image_url', image_url: { url: cover.url } },
    ] },
    { role: 'assistant', content: 'Here they are.' },
  ]);
});

test('a tool call cut at the token limit is left out of the answer, which ends on its text with the limit as reason',
  async () => {
    // The model is writing the arguments of a call when the provider stops at the token limit.
    const unfinished = { index: 0, id: 'call_1', function: { name: 'search', arguments: '{"q":"ca' } };
    const cut = [
      { choices: [{ delta: { tool_calls: [unfinished] } }] },
      { choices: [{ delta: {}, finish_reason: 'length' }] },
    ];
    const ask = async (events: unknown[]) => (await webSession(config(played([stream(events)]).fetch)).chat({
      messages: [{ role: 'user', content: 'A calm book' }],
    }));
    const silent = await ask(cut);
    assert.deepEqual([silent.message, silent.finishReason], [{ role: 'assistant', content: '' }, 'length']);
    const said = await ask([{ choices: [{ delta: { content: 'Let me look.' } }] }, ...cut]);
    assert.deepEqual([said.message, said.finishReason], [{ role: 'assistant', content: 'Let me look.' }, 'length']);

    // The conversation loop runs no tool, and a cut answer with no text leaves the visitor a blank turn.
    const tools = searchTools();
    const { fetch, calls } = played([stream(cut)]);
    await assert.rejects(runConversation({
      session: webSession(config(fetch)), tools, messages: [{ role: 'user', content: 'A calm book' }],
    }), { ...INTERRUPTED, message: 'The answer ended without any text, with the finish reason length' });
    assert.deepEqual(tools.ran, []);
    assert.equal(calls.length, 1);
  });

test('an answer the provider\'s filter stopped runs none of its tool calls and ends with the filter as reason',
  async () => {
    // The first call is whole. The filter stopped the second one before its arguments, which would read as {}.
    const search = (index: number, args: string) => {
      const call = { index, id: `call_${index}`, function: { name: 'search', arguments: args } };
      return { choices: [{ delta: { tool_calls: [call] } }] };
    };
    const filtered = [
      search(0, '{"q":"calm"}'), search(1, ''), { choices: [{ delta: {}, finish_reason: 'content_filter' }] },
    ];
    const tools = searchTools();
    const { fetch, calls } = played([stream(filtered), stream(TEXT_ANSWER)]);
    await assert.rejects(runConversation({
      session: webSession(config(fetch)), tools, messages: [{ role: 'user', content: 'A calm book' }],
    }), { ...INTERRUPTED, message: 'The answer ended without any text, with the finish reason contentFilter' });
    assert.deepEqual(tools.ran, []);
    assert.equal(calls.length, 1);
  });

test('a tool call whose arguments are not a JSON object is not run, and the answer stops as interrupted', async () => {
  for (const args of ['{"q":"ca', '["calm"]']) {
    const written = { index: 0, id: 'call_1', function: { name: 'search', arguments: args } };
    const answer = [{ choices: [{ delta: { tool_calls: [written] }, finish_reason: 'tool_calls' }] }];
    const tools = searchTools();
    await assert.rejects(runConversation({
      session: webSession(config(played([stream(answer)]).fetch)), tools,
      messages: [{ role: 'user', content: 'A calm book' }],
    }), { ...INTERRUPTED, message: /^OpenRouter: Tool call arguments are not/ }, args);
    assert.deepEqual(tools.ran, [], args);
  }
});

test('tool calls streamed with no index, as Gemini streams them, are kept and run', async () => {
  // Gemini's OpenAI compatible stream sends each call whole, with its id and no index, and finishes with `stop`.
  const call = (id: string, query: string) => ({
    id, type: 'function', function: { name: 'search', arguments: JSON.stringify({ q: query }) },
  });
  const gemini = [
    {
      model: 'gemini-3.5-flash-lite',
      choices: [{ delta: { role: 'assistant', tool_calls: [call('call_7', 'calm')] } }],
    },
    { choices: [{ delta: { tool_calls: [call('call_8', 'quiet')] } }] },
    { choices: [{ delta: { role: 'assistant' }, finish_reason: 'stop' }] },
  ];
  const direct = await webSession(config(played([stream(gemini)]).fetch)).chat({ messages: [] });
  assert.equal(direct.finishReason, 'toolCalls');
  assert.deepEqual(direct.message.toolCalls, [
    { id: 'call_7', name: 'search', arguments: { q: 'calm' } },
    { id: 'call_8', name: 'search', arguments: { q: 'quiet' } },
  ]);

  const tools = searchTools();
  const { fetch } = played([stream(gemini), stream(TEXT_ANSWER)]);
  const added = await runConversation({
    session: webSession(config(fetch)), tools, messages: [{ role: 'user', content: 'A calm book' }],
  });
  assert.deepEqual(tools.ran, [{ name: 'search', args: { q: 'calm' } }, { name: 'search', args: { q: 'quiet' } }]);
  assert.equal(added.at(-1)?.content, 'Read Piranesi.');
});

test('a call streamed in pieces with no index is joined by its id, and a piece with no id starts one', async () => {
  const pieces = [
    { choices: [{ delta: { tool_calls: [{ id: 'call_7', function: { name: 'search', arguments: '{"q":' } }] } }] },
    { choices: [{ delta: { tool_calls: [{ id: 'call_7', function: { arguments: '"calm"}' } }] } }] },
    { choices: [{ delta: { tool_calls: [{ function: { name: 'search', arguments: '{"q":"quiet"}' } }] } }] },
    { choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
  ];
  const { message } = await webSession(config(played([stream(pieces)]).fetch)).chat({ messages: [] });
  assert.deepEqual(message.toolCalls, [
    { id: 'call_7', name: 'search', arguments: { q: 'calm' } },
    { id: 'call_1', name: 'search', arguments: { q: 'quiet' } },
  ]);
});

test('an answer OpenAI refused streams the words of its refusal and returns them as its text', async () => {
  const { fetch } = played([stream([
    { model: 'openai/gpt-4o', choices: [{ delta: { role: 'assistant', content: '', refusal: null } }] },
    { choices: [{ delta: { refusal: 'I\'m sorry, ' } }] },
    { choices: [{ delta: { content: null, refusal: 'I can\'t help with that.' } }] },
    { choices: [{ delta: {}, finish_reason: 'stop' }] },
  ])]);
  const streamed: string[] = [];
  const response = await webSession(config(fetch)).chat({
    messages: [{ role: 'user', content: 'Something the model refuses' }],
    options: { responseFormat: { type: 'json', schema: { type: 'object' } } },
    onText: (delta) => streamed.push(delta),
  });
  assert.equal(response.message.content, 'I\'m sorry, I can\'t help with that.');
  assert.deepEqual(streamed, ['I\'m sorry, ', 'I can\'t help with that.']);
});

test('a model the provider does not offer is refused with the code the site words for it', async () => {
  const refusal = Response.json({ error: { code: 404, message: 'No endpoints found for vendor/retired.' } },
    { status: 404 });
  await assert.rejects(webSession(config(played([refusal]).fetch)).chat({ messages: [] }), {
    status: 404, message: 'OpenRouter: No endpoints found for vendor/retired.', code: 'model_unavailable',
  });
});

test('a refused call carries the provider\'s status, its own message and the code the site words', async () => {
  const refusal = Response.json(
    { error: { type: 'plan_error', code: 'plan_site_rate_limited', message: 'Too many requests from this site.' } },
    { status: 429, headers: { 'retry-after': '20' } },
  );
  const { fetch } = played([refusal]);
  await assert.rejects(webSession(config(fetch, { providerName: 'TensorPass' })).chat({ messages: [] }), {
    name: 'WalletRequestError', status: 429, message: 'TensorPass: Too many requests from this site.',
    code: 'site_busy',
  });
});

test('a 401 renews the credential once, and a second 401 signs the visitor out of the refused key', async () => {
  const unauthorized = () => Response.json({ error: { message: 'This plan token is not valid.' } }, { status: 401 });
  const renewed = played([unauthorized(), stream(TEXT_ANSWER)]);
  const renew = async (): Promise<WebCredential> => ({ account: 'openrouter', key: 'key-2' });
  const response = await webSession(config(renewed.fetch, { renew })).chat({ messages: [] });
  assert.equal(response.message.content, 'Read Piranesi.');
  assert.equal(renewed.calls[1].headers.get('authorization'), 'Bearer key-2');

  const refused: WebCredential[] = [];
  const dead = played([unauthorized()]);
  await assert.rejects(webSession(config(dead.fetch, { onRefused: (credential) => refused.push(credential) }))
    .chat({ messages: [] }), { status: 401, message: 'OpenRouter: This plan token is not valid.' });
  assert.deepEqual(refused, [{ account: 'openrouter', key: 'key-1' }]);
  assert.equal(dead.calls.length, 1);
});

// OpenRouter's 403s, as https://openrouter.ai/docs/api-reference/errors writes them: `error.code` is the status.
const FLAGGED = {
  code: 403, message: 'Your chosen model requires moderation and your input was flagged',
  metadata: {
    reasons: ['harassment'], flagged_input: 'a question', provider_name: 'OpenAI', model_slug: 'openai/gpt-4o',
  },
};
const BUDGET_SPENT = {
  code: 403, message: 'Budget limit exceeded (weekly limit). Contact your org admin',
  metadata: { limit_source: 'openrouter_key_limit', limit_usd: 5, spend_usd: 5 },
};

test('a 403 keeps the credential: a flagged question is refused, and a spent budget reads as a limit', async () => {
  const refused: WebCredential[] = [];
  const onRefused = (credential: WebCredential) => refused.push(credential);
  const answers: [typeof FLAGGED | typeof BUDGET_SPENT, string][] = [
    [FLAGGED, 'provider_refused'], [BUDGET_SPENT, 'account_limit'],
  ];
  for (const [error, code] of answers) {
    const { fetch } = played([Response.json({ error }, { status: 403 })]);
    await assert.rejects(webSession(config(fetch, { onRefused })).chat({ messages: [] }), {
      status: 403, message: `OpenRouter: ${error.message}`, code,
    });
  }
  assert.deepEqual(refused, []);
});

test('a refusal longer than 4096 characters keeps its message and code', async () => {
  // OpenRouter's content policy 403 carries the provider's whole payload in `metadata.raw`, however long it is.
  const raw = JSON.stringify({ error: { type: 'invalid_request_error', message: 'Blocked. '.repeat(600) } });
  const blocked = {
    code: 403, message: 'The provider blocked this content', metadata: { provider_name: 'OpenAI', raw },
  };
  const budget = { ...BUDGET_SPENT, metadata: { ...BUDGET_SPENT.metadata, raw } };
  const answers: [typeof blocked | typeof budget, string][] = [
    [blocked, 'provider_refused'], [budget, 'account_limit'],
  ];
  for (const [error, code] of answers) {
    assert.ok(JSON.stringify({ error }).length > 4096);
    const { fetch } = played([Response.json({ error }, { status: 403 })]);
    await assert.rejects(webSession(config(fetch)).chat({ messages: [] }), {
      status: 403, message: `OpenRouter: ${error.message}`, code,
    });
  }
});

test('a 403 the provider sends inside the stream before any text refuses the question', async () => {
  const blocked = {
    id: 'gen-1', object: 'chat.completion.chunk',
    error: {
      code: 403, message: 'Blocked by the model\'s content filter',
      metadata: { error_type: 'content_policy_violation' },
    },
    choices: [{ index: 0, delta: { content: '' }, finish_reason: 'error' }],
  };
  const answers: [unknown, string][] = [
    [blocked, 'provider_refused'], [{ ...blocked, error: BUDGET_SPENT }, 'account_limit'],
  ];
  for (const [event, code] of answers) {
    const { fetch } = played([stream([event])]);
    await assert.rejects(webSession(config(fetch)).chat({ messages: [] }), { status: 403, code });
  }
});

test('an error the provider sends inside the stream stops the answer with its message', async () => {
  const { fetch } = played([stream([TEXT_ANSWER[0], { error: { code: 502, message: 'Upstream stopped' } }])]);
  await assert.rejects(webSession(config(fetch)).chat({ messages: [] }), {
    status: 502, message: 'OpenRouter: Upstream stopped', code: 'answer_interrupted',
  });
});

function eventsOf(events: unknown[]): string {
  return events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('');
}

// A body that closes after its events with neither `[DONE]` nor, unless an event gives one, a finish reason.
function closedStream(events: unknown[]): Response {
  return new Response(eventsOf(events), { headers: { 'content-type': 'text/event-stream' } });
}

// A body that sends its events and stays open, as a provider still answering does, and says whether the page
// cancelled it.
function openStream(events: unknown[]): { response: Response; cancelled: () => boolean } {
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({
    start: (controller) => controller.enqueue(new TextEncoder().encode(eventsOf(events))),
    cancel: () => {
      cancelled = true;
    },
  });
  const response = new Response(body, { headers: { 'content-type': 'text/event-stream' } });
  return { response, cancelled: () => cancelled };
}

test('a stream that closes without a finish reason or [DONE] is interrupted, and its text was streamed', async () => {
  const streamed: string[] = [];
  const { fetch } = played([closedStream([TEXT_ANSWER[0]])]);
  await assert.rejects(webSession(config(fetch)).chat({
    messages: [], onText: (delta) => streamed.push(delta),
  }), { code: 'answer_interrupted', message: 'OpenRouter: the answer ended without a finish signal' });
  assert.deepEqual(streamed, ['Read ']);
});

test('a finish reason without [DONE] completes the answer', async () => {
  const { fetch } = played([closedStream([TEXT_ANSWER[1]])]);
  const response = await webSession(config(fetch)).chat({ messages: [] });
  assert.equal(response.message.content, 'Piranesi.');
  assert.equal(response.finishReason, 'stop');
});

test('an error event after text, and an onText that throws, cancel the provider\'s stream', async () => {
  const failed = openStream([TEXT_ANSWER[0], { error: { message: 'Provider overloaded', code: 502 } }]);
  await assert.rejects(webSession(config(played([failed.response]).fetch)).chat({ messages: [] }), {
    code: 'answer_interrupted',
  });
  assert.equal(failed.cancelled(), true);

  const thrown = openStream([TEXT_ANSWER[0]]);
  await assert.rejects(webSession(config(played([thrown.response]).fetch)).chat({
    messages: [],
    onText: () => {
      throw new Error('the page could not show the text');
    },
  }), { code: 'answer_interrupted' });
  assert.equal(thrown.cancelled(), true);
});

test('a provider the page cannot reach, and a stream cut after text, fail with their codes', async () => {
  const offline: HttpFetch = async () => {
    throw new TypeError('Failed to fetch');
  };
  await assert.rejects(webSession(config(offline)).chat({ messages: [] }), {
    status: 502, code: 'provider_unreachable', message: 'OpenRouter: Failed to fetch',
  });
  let pulls = 0;
  const cut = new ReadableStream<Uint8Array>({
    pull(controller) {
      pulls += 1;
      if (pulls === 1) {
        controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(TEXT_ANSWER[0])}\n\n`));
      } else {
        controller.error(new TypeError('network error'));
      }
    },
  });
  const { fetch } = played([new Response(cut, { headers: { 'content-type': 'text/event-stream' } })]);
  await assert.rejects(webSession(config(fetch)).chat({ messages: [] }), { code: 'answer_interrupted' });
});

// A provider the test feeds by hand: the call resolves with a stream it writes to, and the fetch rejects with the
// signal's reason once aborted, as a browser's fetch does while it waits for the headers.
function heldProvider(answers: boolean) {
  const encoder = new TextEncoder();
  let write: (text: string) => void = () => undefined;
  let called: () => void = () => undefined;
  const reached = new Promise<void>((resolve) => {
    called = resolve;
  });
  const fetch: HttpFetch = (_, init) => new Promise((resolve, reject) => {
    called();
    init.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
    if (answers) {
      resolve(new Response(new ReadableStream<Uint8Array>({
        start(controller) {
          write = (text) => controller.enqueue(encoder.encode(text));
        },
      }), { headers: { 'content-type': 'text/event-stream' } }));
    }
  });
  return { fetch, reached, write: (text: string) => write(text) };
}

// Whether a promise settled once the work queued so far ran.
async function settledYet(answer: Promise<unknown>): Promise<boolean> {
  let settled = false;
  answer.then(() => undefined, () => undefined).finally(() => {
    settled = true;
  });
  await new Promise(setImmediate);
  return settled;
}

test('a provider that sends no byte for 5 minutes fails as down before any text, and as interrupted after it',
  async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const headless = heldProvider(false);
    const waiting = webSession(config(headless.fetch)).chat({ messages: [] });
    await headless.reached;
    t.mock.timers.tick(PROVIDER_SILENCE_MS - 1);
    assert.equal(await settledYet(waiting), false);
    t.mock.timers.tick(1);
    await assert.rejects(waiting, { status: 504, code: 'provider_down' });

    const silent = heldProvider(true);
    let streamed = () => undefined as void;
    const texted = new Promise<void>((resolve) => {
      streamed = resolve;
    });
    const cut = webSession(config(silent.fetch)).chat({ messages: [], onText: () => streamed() });
    await silent.reached;
    silent.write(`data: ${JSON.stringify(TEXT_ANSWER[0])}\n\n`);
    await texted;
    t.mock.timers.tick(PROVIDER_SILENCE_MS - 1);
    assert.equal(await settledYet(cut), false);
    t.mock.timers.tick(1);
    await assert.rejects(cut, { status: 504, code: 'answer_interrupted' });
  });

test('a provider that sends keepalive comments while its model thinks keeps the call past 5 minutes', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const thinking = heldProvider(true);
  const answer = webSession(config(thinking.fetch)).chat({ messages: [] });
  await thinking.reached;
  await new Promise(setImmediate);
  for (let minute = 0; minute < 20; minute += 4) {
    t.mock.timers.tick(PROVIDER_SILENCE_MS - 1_000);
    thinking.write(': OPENROUTER PROCESSING\n\n');
    await new Promise(setImmediate);
  }
  assert.equal(await settledYet(answer), false);
  thinking.write(TEXT_ANSWER.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('') + 'data: [DONE]\n\n');
  assert.equal((await answer).message.content, 'Read Piranesi.');
});
