// Unit tests of the chat completions request as the wallet reads it.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openAiChat } from './openAiChat.ts';

const URL_CHAT = new URL('https://api.openai.com/v1/chat/completions');
const TOOLS = ['search', 'reserve'].map((name) => ({ type: 'function', function: { name } }));

function readAllowed(allowedTools: Record<string, unknown>) {
  const body = {
    messages: [{ role: 'user', content: 'Find me a book' }],
    tools: TOOLS,
    tool_choice: { type: 'allowed_tools', allowed_tools: allowedTools },
  };
  return openAiChat.read(body, URL_CHAT).request;
}

test('allowed_tools offers the model only the functions it names', () => {
  const one = readAllowed({ mode: 'required', tools: [{ type: 'function', function: { name: 'reserve' } }] });
  assert.deepEqual(one.tools?.map((tool) => tool.name), ['reserve']);
  assert.deepEqual(one.options?.toolChoice, { name: 'reserve' });
});

test('an allowed_tools choice the wallet cannot honour is refused with a 400 that says why', () => {
  const search = { type: 'function', function: { name: 'search' } };
  const refusals: [Record<string, unknown>, string][] = [
    [{ mode: 'auto', tools: [{ type: 'function', function: { name: 'cancel' } }] },
      'The allowed tools name cancel, which the request does not declare'],
    [{ mode: 'required', tools: [search, { type: 'function', function: { name: 'cancel' } }] },
      'The allowed tools name cancel, which the request does not declare'],
    [{ mode: 'auto', tools: [{ type: 'custom', custom: { name: 'grammar' } }] },
      'AI Wallet does not take custom tools in allowed_tools'],
    [{ mode: 'auto', tools: [{ type: 'function', function: {} }] },
      'AI Wallet does not take a function without a name in allowed_tools'],
    [{ mode: 'auto', tools: [] }, 'AI Wallet does not take allowed_tools without a function'],
    [{ mode: 'none', tools: [search] }, 'AI Wallet does not take the none mode of allowed_tools'],
    [{ tools: [search] }, 'AI Wallet does not take the missing mode of allowed_tools'],
  ];
  for (const [allowedTools, message] of refusals) {
    assert.throws(() => readAllowed(allowedTools), { status: 400, message }, JSON.stringify(allowedTools));
  }
});

test('a request for logprobs is refused with a 400, since the answer would come back without them', () => {
  const messages = [{ role: 'user', content: 'Hi' }];
  assert.throws(() => openAiChat.read({ messages, logprobs: true, top_logprobs: 3 }, URL_CHAT), {
    status: 400, message: 'AI Wallet does not take logprobs: its answers carry no token likelihoods',
  });
  const read = openAiChat.read({ messages, logprobs: false }, URL_CHAT).request;
  assert.deepEqual(read.messages, [{ role: 'user', content: 'Hi' }]);
});

test('a tool message holding an image is refused with a 400, as OpenAI refuses it too', () => {
  const call = { id: 'call_1', type: 'function', function: { name: 'search', arguments: '{}' } };
  const messages = [
    { role: 'user', content: 'Show me the cover' },
    { role: 'assistant', content: null, tool_calls: [call] },
    {
      role: 'tool',
      tool_call_id: 'call_1',
      content: [
        { type: 'text', text: 'The cover' },
        { type: 'image_url', image_url: { url: 'data:image/png;base64,iVBO' } },
      ],
    },
  ];
  assert.throws(() => openAiChat.read({ messages, tools: TOOLS }, URL_CHAT), {
    status: 400, message: 'AI Wallet does not take images inside a chat completions tool message, which holds text '
      + 'only; send them in a user message after the tool messages',
  });
  const text = { ...messages[2], content: [{ type: 'text', text: 'The cover' }] };
  const read = openAiChat.read({ messages: [...messages.slice(0, 2), text], tools: TOOLS }, URL_CHAT).request;
  assert.deepEqual(read.messages[2], { role: 'tool', toolCallId: 'call_1', name: 'search', content: 'The cover' });
});

test('an answer asked for in audio is refused with a 400, since the wallet answers in text only', () => {
  const messages = [{ role: 'user', content: 'Read me the blurb' }];
  const audio = { voice: 'alloy', format: 'wav' };
  assert.throws(() => openAiChat.read({ messages, modalities: ['text', 'audio'], audio }, URL_CHAT), {
    status: 400, message: 'AI Wallet does not take answers in audio; ask for text and turn it into speech on the page',
  });
  const read = openAiChat.read({ messages, modalities: ['text'] }, URL_CHAT).request;
  assert.deepEqual(read.messages, [{ role: 'user', content: 'Read me the blurb' }]);
});

test('a web search and functions outside tools are refused with a 400, where the model answered without them', () => {
  const question = [{ role: 'user', content: 'What changed in the news today?' }];
  const search = { messages: question, web_search_options: { search_context_size: 'low' } };
  assert.throws(() => openAiChat.read(search, URL_CHAT), {
    status: 400, message: 'AI Wallet does not take the field web_search_options',
  });
  const functions = { messages: question, functions: [{ name: 'search', parameters: { type: 'object' } }] };
  assert.throws(() => openAiChat.read(functions, URL_CHAT), {
    status: 400, message: 'AI Wallet does not take the field functions',
  });
  const read = openAiChat.read({ messages: question, functions: [], web_search_options: null }, URL_CHAT).request;
  assert.equal(read.tools, undefined);
});

test('a tool message\'s text parts reach the model a part to a line, so `42` and `17` do not read as `4217`', () => {
  const call = { id: 'call_1', type: 'function', function: { name: 'search', arguments: '{}' } };
  const messages = [
    { role: 'user', content: 'How many orders?' },
    { role: 'assistant', content: null, tool_calls: [call] },
    {
      role: 'tool',
      tool_call_id: 'call_1',
      content: [{ type: 'text', text: 'open orders: 42' }, { type: 'text', text: 'closed orders: 17' }],
    },
  ];
  const read = openAiChat.read({ messages, tools: TOOLS }, URL_CHAT).request;
  assert.deepEqual(read.messages[2], {
    role: 'tool', toolCallId: 'call_1', name: 'search', content: 'open orders: 42\nclosed orders: 17',
  });
});

test('the text parts of a system or developer message reach the model as paragraphs, not run together', () => {
  for (const role of ['system', 'developer']) {
    const content = [{ type: 'text', text: 'Answer in French.' }, { type: 'text', text: 'Keep it short.' }];
    const read = openAiChat.read({ messages: [{ role, content }, { role: 'user', content: 'Hi' }] }, URL_CHAT).request;
    assert.deepEqual(read.messages[0], { role: 'system', content: 'Answer in French.\n\nKeep it short.' }, role);
  }
});

test('null or omitted tool description and parameters default to empty string and empty schema', () => {
  const tools = [
    { type: 'function', function: { name: 'omitted' } },
    { type: 'function', function: { name: 'null_desc', description: null } },
    { type: 'function', function: { name: 'null_params', parameters: null } },
    { type: 'function', function: { name: 'both_null', description: null, parameters: null } },
  ];
  const read = openAiChat.read({ messages: [{ role: 'user', content: 'Hi' }], tools }, URL_CHAT).request;
  assert.deepEqual(read.tools, [
    { name: 'omitted', description: '', inputSchema: { type: 'object', properties: {} } },
    { name: 'null_desc', description: '', inputSchema: { type: 'object', properties: {} } },
    { name: 'null_params', description: '', inputSchema: { type: 'object', properties: {} } },
    { name: 'both_null', description: '', inputSchema: { type: 'object', properties: {} } },
  ]);
});

test('a tool choice word OpenAI does not take is refused with a 400 that names it, where the wallet got it', () => {
  const read = (toolChoice: unknown) => openAiChat.read(
    { messages: [{ role: 'user', content: 'Find me a book' }], tools: TOOLS, tool_choice: toolChoice },
    URL_CHAT,
  ).request.options?.toolChoice;
  for (const word of ['auto', 'none', 'required']) {
    assert.equal(read(word), word);
  }
  for (const word of ['any', 'requried', 'constructor']) {
    const refusal = { status: 400, message: `AI Wallet does not take the ${word} tool choice` };
    assert.throws(() => read(word), refusal, word);
  }
});

test('a response format other than text, json_object or json_schema is refused with a 400', () => {
  const messages = [{ role: 'user', content: 'Hi' }];
  const formatOf = (responseFormat: unknown) => (
    openAiChat.read({ messages, response_format: responseFormat }, URL_CHAT).request.options?.responseFormat
  );
  assert.equal(formatOf({ type: 'text' }), undefined);
  assert.equal(formatOf(null), undefined);
  assert.deepEqual(formatOf({ type: 'json_object' }), { type: 'json' });
  const schema = { type: 'object', properties: { city: { type: 'string' } } };
  assert.deepEqual(formatOf({ type: 'json_schema', json_schema: { name: 'city', schema } }),
    { type: 'json', name: 'city', schema });
  for (const format of [{ type: 'xml' }, 'json', [], {}, { type: 7 }, { type: { toString: null } }]) {
    assert.throws(() => formatOf(format), { status: 400 }, JSON.stringify(format));
  }
  assert.throws(() => formatOf({ type: 'xml' }), {
    status: 400, message: 'AI Wallet does not take the xml response format',
  });
  assert.throws(() => formatOf({ type: { toString: null } }), {
    status: 400, message: 'The field response_format.type of the request is not a text',
  });
});

test('a json_schema response format without its json_schema object is refused with a 400 that names the field', () => {
  const messages = [{ role: 'user', content: 'Hi' }];
  const formatOf = (format: Record<string, unknown>) => (
    openAiChat.read({ messages, response_format: { type: 'json_schema', ...format } }, URL_CHAT)
      .request.options?.responseFormat
  );
  const schema = { type: 'object', properties: { city: { type: 'string' } } };
  const refused: [Record<string, unknown>, string][] = [
    [{}, 'response_format.json_schema'],
    // The shape of the Responses API, whose schema sits beside the type.
    [{ name: 'city', schema }, 'response_format.json_schema'],
    [{ json_schema: null }, 'response_format.json_schema'],
    [{ json_schema: 'city' }, 'response_format.json_schema'],
    [{ json_schema: [schema] }, 'response_format.json_schema'],
    [{ json_schema: { name: 'city', schema: 'city' } }, 'response_format.json_schema.schema'],
  ];
  for (const [format, field] of refused) {
    const refusal = { status: 400, message: `The field ${field} of the request is not an object` };
    assert.throws(() => formatOf(format), refusal, JSON.stringify(format));
  }
  // OpenAI's chat completions leave `schema` optional inside `json_schema`.
  assert.deepEqual(formatOf({ json_schema: { name: 'city' } }), { type: 'json', name: 'city' });
});
