// The OpenAI Responses protocol, the default path of the Vercel AI SDK's `openai()` models and of
// the OpenAI SDK's `responses` API. The wallet keeps no conversation, so a request carries its
// whole input. Streamed answers go as typed events: the message item and its text deltas, one item
// per tool call, then `response.completed` with the usage.
// The Vercel AI SDK, whose `store` option is on unless the site turns it off, names the text of an
// earlier answer by an `item_reference` to its message id instead of sending it again. Each fetch
// keeps in memory the text of the messages it answered, the last 256 it wrote or read, and reads a
// reference as the assistant message it names. Nothing is written to storage, so a chat restored
// after a reload names messages the fetch never saw: the site sets `store: false` for those.
// HONOURED lists the top level fields the reader takes into the request, `include` with a check of its value. IGNORED
// lists the fields it leaves out: those that change neither the shape nor the content of the answer, and `reasoning`
// and `truncation`, which tune how the model reasons and how much of a long input it reads, with settings the
// wallet's chat format has no place for. The `verbosity` inside `text` is left out for the same reason. Any other
// field gets a 400 that names it, a field OpenAI adds later too, until someone adds it to one of the lists. Among
// them are `previous_response_id`, `conversation` and `prompt`, which name what OpenAI stores and the wallet keeps
// none of, and `background`, which asks OpenAI to keep the answer for a later call.
// A `configuration_update` item of the input changes the settings of the answers after it. Its text format is honoured
// as the request's own, and its reasoning effort is left out as `reasoning` is.

import { instructionsText, textOf } from '../chatContent.ts';
import type {
  AssistantMessage, ChatMessage, ChatResponse, ContentPart, JsonSchema, ResponseFormat, ToolCall, ToolChoice,
  ToolDefinition, Usage,
} from '../types.ts';
import type { WalletRequestError } from '../walletProvider.ts';
import type { EventWriter } from './eventStream.ts';
import type { WalletAnswer } from './walletAnswer.ts';
import {
  EMPTY_PARAMETERS, LOGPROBS, allowedToolUse, declaredToolChoice, errorType, filePart, invalidField, objectList,
  optionalText, refuseUnlistedFields, requestToolArguments, requiredObject, toolMode, toolNameOf, toolResultContent,
  unsupported, userContent,
} from './wireProtocol.ts';
import type { AnswerContext, RequestFields, StreamError, ToolUse, WireProtocol, WireRequest } from './wireProtocol.ts';

interface InputPart {
  type: string;
  text?: string;
  refusal?: string;
  image_url?: string;
  file_data?: string;
  filename?: string;
}

interface TextSettings {
  format?: { type: string; name?: string; schema?: JsonSchema; strict?: boolean };
}

interface InputItem {
  type?: string;
  id?: string;
  role?: string;
  content?: string | InputPart[];
  call_id?: string;
  name?: string;
  arguments?: string;
  output?: string | InputPart[];
  text?: TextSettings | null;
}

interface WireTool {
  type: string;
  name?: string;
  description?: string;
  parameters?: JsonSchema;
}

// One entry of an `allowed_tools` choice, which names a function as a function choice does.
interface AllowedTool {
  type: string;
  name?: string;
}

interface ResponsesBody {
  input?: string | InputItem[];
  instructions?: string;
  tools?: WireTool[];
  tool_choice?: string | { type: string; name?: string; mode?: string; tools?: AllowedTool[] } | null;
  text?: TextSettings;
  max_output_tokens?: number;
  temperature?: number;
  top_p?: number;
  parallel_tool_calls?: boolean;
  include?: string[];
  stream?: boolean;
}

// The fields of the Responses reference (https://platform.openai.com/docs/api-reference/responses/create) the reader
// takes.
const HONOURED = new Set([
  'input', 'instructions', 'tools', 'tool_choice', 'parallel_tool_calls', 'text', 'max_output_tokens', 'temperature',
  'top_p', 'stream', 'include',
]);

// The model is the one the visitor picked for the site in the wallet. The next fields name, store, cache or bill the
// request on OpenAI's side, pad the stream's events, or cap the calls of built-in tools, which the reader refuses.
// `reasoning` sets the reasoning effort and its summary, and `truncation` lets OpenAI drop the middle of an input too
// long for the model: the model answers on the thinking effort the visitor set in the wallet and reads the whole input.
const IGNORED = new Set([
  'model', 'user', 'safety_identifier', 'metadata', 'store', 'service_tier', 'prompt_cache_key',
  'prompt_cache_retention', 'prompt_cache_options', 'stream_options', 'max_tool_calls', 'reasoning', 'truncation',
]);

const FIELDS: RequestFields = { honoured: HONOURED, ignored: IGNORED };

// The fields of a `configuration_update` item (https://developers.openai.com/api/docs/guides/reasoning).
const UPDATE_FIELDS: RequestFields = {
  honoured: new Set(['type', 'text']), ignored: new Set(['id', 'reasoning']),
};

const ANSWERED_MESSAGES = 256;

// The text of the messages one fetch answered, by message id. Writing or reading a message moves it last, so the
// messages of a chat still going stay while those of older chats leave. The AI SDK sends a call to one of the
// site's tools as its whole item, so only messages are kept.
class AnsweredMessages {
  private readonly texts = new Map<string, string>();

  write(id: string, text: string): void {
    this.texts.delete(id);
    this.texts.set(id, text);
    if (this.texts.size > ANSWERED_MESSAGES) {
      this.texts.delete(this.texts.keys().next().value!);
    }
  }

  read(id: string): string {
    const text = this.texts.get(id);
    if (text === undefined) {
      throw unsupported(`an item_reference to ${id}, a message this page did not answer since it loaded. A chat `
        + 'the site restores names messages of an earlier page: set store: false in the OpenAI provider options '
        + '(providerOptions: { openai: { store: false } }) so the AI SDK sends each earlier answer whole');
    }
    this.write(id, text);
    return text;
  }
}

// The conversation being read, with the name of each tool call for the results that answer it and the text format the
// answer is asked in.
interface Reading {
  messages: ChatMessage[];
  names: Map<string, string>;
  answered: AnsweredMessages;
  format: TextSettings['format'];
}

function partOf(part: InputPart): ContentPart {
  if (part.type === 'input_text' || part.type === 'output_text') {
    return { type: 'text', text: part.text ?? '' };
  }
  if (part.type === 'refusal') {
    return { type: 'text', text: part.refusal ?? '' };
  }
  if (part.type === 'input_image' && part.image_url) {
    return { type: 'image', url: part.image_url };
  }
  if (part.type === 'input_file') {
    return filePart(part.file_data, part.filename);
  }
  throw unsupported(`${part.type} content`);
}

function partsOf(content: string | InputPart[] | undefined, field: string): ContentPart[] {
  if (typeof content === 'string') {
    return content ? [{ type: 'text', text: content }] : [];
  }
  return objectList(content, field).map(partOf);
}

// The id that ties a function call to its output, which neither may leave out.
function callIdOf(item: InputItem): string {
  if (!item.call_id) {
    throw unsupported(`a ${item.type} item without a call_id`);
  }
  return item.call_id;
}

// A function call joins the assistant turn just before it, as the provider produced them together.
function readFunctionCall({ messages, names }: Reading, item: InputItem): void {
  if (!item.name) {
    throw unsupported('a function_call item without a name');
  }
  const call: ToolCall = { id: callIdOf(item), name: item.name, arguments: requestToolArguments(item.arguments) };
  names.set(call.id, call.name);
  const last = messages.at(-1);
  if (last?.role === 'assistant') {
    last.toolCalls = [...(last.toolCalls ?? []), call];
  } else {
    messages.push({ role: 'assistant', content: '', toolCalls: [call] });
  }
}

function readMessage(item: InputItem): ChatMessage {
  const parts = partsOf(item.content, 'content');
  switch (item.role) {
    case 'system':
    case 'developer':
      return { role: 'system', content: instructionsText(parts) };
    case 'user':
      return { role: 'user', content: userContent(parts) };
    case 'assistant':
      return { role: 'assistant', content: textOf(parts) } satisfies AssistantMessage;
    default:
      throw unsupported(`${item.role} messages`);
  }
}

// An assistant message this fetch answered, named by its id.
function readReference({ messages, answered }: Reading, item: InputItem): void {
  if (!item.id) {
    throw unsupported('an item_reference without an id');
  }
  messages.push({ role: 'assistant', content: answered.read(item.id) });
}

// Each setting of an update holds until a later update replaces it, so the last text format read is the one the answer
// takes. An update of the reasoning effort alone leaves the format as it was.
function readUpdate(reading: Reading, item: InputItem): void {
  refuseUnlistedFields({ ...item }, UPDATE_FIELDS, 'configuration_update');
  reading.format = item.text?.format ?? reading.format;
}

// Reasoning items hold the provider's own thinking, which another account cannot read.
function readItem(reading: Reading, item: InputItem): void {
  if (item.type === 'item_reference') {
    readReference(reading, item);
  } else if (item.type === 'function_call') {
    readFunctionCall(reading, item);
  } else if (item.type === 'function_call_output') {
    const toolCallId = callIdOf(item);
    const content = toolResultContent(partsOf(item.output, 'output'));
    reading.messages.push({ role: 'tool', toolCallId, name: toolNameOf(reading.names, toolCallId), content });
  } else if (item.type === undefined || item.type === 'message') {
    reading.messages.push(readMessage(item));
  } else if (item.type === 'configuration_update') {
    readUpdate(reading, item);
  } else if (item.type !== 'reasoning') {
    throw unsupported(`${item.type} input items`);
  }
}

function readInput(body: ResponsesBody, answered: AnsweredMessages): Reading {
  const reading: Reading = { messages: [], names: new Map(), answered, format: body.text?.format };
  if (body.instructions) {
    reading.messages.push({ role: 'system', content: body.instructions });
  }
  const items = typeof body.input === 'string'
    ? [{ role: 'user', content: body.input }]
    : objectList(body.input, 'input');
  items.forEach((item) => readItem(reading, item));
  return reading;
}

function readTools(tools?: WireTool[] | null): ToolDefinition[] | undefined {
  if (tools === undefined || tools === null) {
    return undefined;
  }
  return objectList(tools, 'tools').map((tool) => {
    if (tool.type !== 'function' || !tool.name) {
      throw unsupported(`${tool.type} tools`);
    }
    return { name: tool.name, description: tool.description ?? '', inputSchema: tool.parameters ?? EMPTY_PARAMETERS };
  });
}

function readToolChoice(choice: ResponsesBody['tool_choice']): ToolChoice | undefined {
  if (!choice) {
    return undefined;
  }
  if (typeof choice !== 'object') {
    return toolMode(choice);
  }
  if (choice.type !== 'function' || !choice.name) {
    throw unsupported(`a ${choice.type} tool choice`);
  }
  if (typeof choice.name !== 'string') {
    throw invalidField('tool_choice.name', 'a text');
  }
  return { name: choice.name };
}

// `allowed_tools` names the functions the model may call, in the mode `auto` or `required`.
function readAllowedTools(listedMode: unknown, listed: AllowedTool[] = [], tools?: ToolDefinition[]): ToolUse {
  const mode = optionalText(listedMode, 'tool_choice.mode');
  if (mode !== 'auto' && mode !== 'required') {
    throw unsupported(`the ${mode ?? 'missing'} mode of allowed_tools`);
  }
  const names = objectList(listed, 'tool_choice.tools').map((entry) => {
    if (optionalText(entry.type, 'tool_choice.tools.type') !== 'function') {
      throw unsupported(`${entry.type} tools in allowed_tools`);
    }
    const name = optionalText(entry.name, 'tool_choice.tools.name');
    if (!name) {
      throw unsupported('a function without a name in allowed_tools');
    }
    return name;
  });
  if (!names.length) {
    throw unsupported('allowed_tools without a function');
  }
  return allowedToolUse(tools, mode, names);
}

function readToolUse(body: ResponsesBody): ToolUse {
  const tools = readTools(body.tools);
  const choice = body.tool_choice;
  if (choice && typeof choice === 'object' && optionalText(choice.type, 'tool_choice.type') === 'allowed_tools') {
    return readAllowedTools(choice.mode, choice.tools, tools);
  }
  return { tools, toolChoice: declaredToolChoice(tools, readToolChoice(choice)) };
}

// OpenAI takes three text formats: text, a JSON object and JSON held to a schema. Any other type decides
// a shape of answer the wallet cannot give, so it is refused rather than read as JSON.
function readFormat(format: NonNullable<ResponsesBody['text']>['format']): ResponseFormat | undefined {
  if (!format) {
    return undefined;
  }
  if (typeof format.type !== 'string') {
    throw invalidField('text.format.type', 'a text');
  }
  if (format.type === 'text') {
    return undefined;
  }
  if (format.type === 'json_object') {
    return { type: 'json' };
  }
  if (format.type === 'json_schema') {
    const schema = requiredObject(format.schema, 'text.format.schema');
    return { type: 'json', name: format.name, schema, strict: format.strict };
  }
  throw unsupported(`the ${format.type} response format`);
}

// The single check of a request's fields. The check of a value comes first, since its message says what is missing.
function refuseUntakenFields(raw: Record<string, unknown>): void {
  if ((raw as ResponsesBody).include?.includes('message.output_text.logprobs')) {
    throw unsupported(LOGPROBS);
  }
  refuseUnlistedFields(raw, FIELDS);
}

function read(raw: Record<string, unknown>, answered: AnsweredMessages): WireRequest {
  refuseUntakenFields(raw);
  const body = raw as ResponsesBody;
  const { tools, toolChoice } = readToolUse(body);
  const { messages, format } = readInput(body, answered);
  return {
    request: {
      messages,
      tools,
      options: {
        maxTokens: body.max_output_tokens,
        temperature: body.temperature,
        topP: body.top_p,
        toolChoice,
        parallelToolCalls: body.parallel_tool_calls,
        responseFormat: readFormat(format),
      },
    },
    stream: body.stream === true,
  };
}

function messageItem(id: string, text: string) {
  return {
    id, type: 'message', status: 'completed', role: 'assistant',
    content: [{ type: 'output_text', text, annotations: [] }],
  };
}

function functionCallItem(call: ToolCall) {
  return {
    id: `fc_${call.id}`, type: 'function_call', status: 'completed',
    call_id: call.id, name: call.name, arguments: JSON.stringify(call.arguments),
  };
}

// OpenAI's usage always counts the tokens written to its cache and those spent reasoning. The wallet reports neither,
// so both count zero, and an app that reads them finds a number.
function wireUsage(usage: Usage | undefined) {
  if (!usage) {
    return null;
  }
  const { inputTokens, outputTokens, cachedInputTokens } = usage;
  return {
    input_tokens: inputTokens,
    input_tokens_details: { cached_tokens: cachedInputTokens, cache_write_tokens: 0 },
    output_tokens: outputTokens,
    output_tokens_details: { reasoning_tokens: 0 },
    total_tokens: inputTokens + outputTokens,
  };
}

function responseObject(context: AnswerContext, model: string, response?: ChatResponse, output: unknown[] = []) {
  const incomplete = response?.finishReason === 'length' || response?.finishReason === 'contentFilter';
  const reason = response?.finishReason === 'length' ? 'max_output_tokens' : 'content_filter';
  return {
    id: `resp_${context.id}`,
    object: 'response',
    created_at: context.created,
    status: response ? (incomplete ? 'incomplete' : 'completed') : 'in_progress',
    model,
    output,
    error: null,
    incomplete_details: incomplete ? { reason } : null,
    usage: wireUsage(response?.usage),
  };
}

function outputItems(context: AnswerContext, { message }: ChatResponse) {
  const text = message.content ? [messageItem(`msg_${context.id}`, message.content)] : [];
  return [...text, ...(message.toolCalls ?? []).map(functionCallItem)];
}

// The sequence number of each answer's next event. A failure's error event, which walletFetch writes once the stream
// failed, takes it too: OpenAI numbers that event as well, and the Vercel AI SDK refuses one without a number.
const nextSequence = new WeakMap<AnswerContext, number>();

// Each event carries its type and a sequence number, as the provider numbers them.
function eventSender(write: EventWriter, context: AnswerContext) {
  return (type: string, fields: Record<string, unknown>) => {
    const sequence = nextSequence.get(context) ?? 0;
    write.send({ type, sequence_number: sequence, ...fields }, type);
    nextSequence.set(context, sequence + 1);
  };
}

function writeMessageEnd(send: ReturnType<typeof eventSender>, id: string, text: string): void {
  const part = { type: 'output_text', text, annotations: [] };
  send('response.output_text.done', { item_id: id, output_index: 0, content_index: 0, text, logprobs: [] });
  send('response.content_part.done', { item_id: id, output_index: 0, content_index: 0, part });
  send('response.output_item.done', { output_index: 0, item: messageItem(id, text) });
}

function writeFunctionCall(send: ReturnType<typeof eventSender>, call: ToolCall, index: number): void {
  const item = functionCallItem(call);
  send('response.output_item.added', { output_index: index, item: { ...item, status: 'in_progress', arguments: '' } });
  send('response.function_call_arguments.delta', { item_id: item.id, output_index: index, delta: item.arguments });
  send('response.function_call_arguments.done', { item_id: item.id, output_index: index, arguments: item.arguments });
  send('response.output_item.done', { output_index: index, item });
}

// The message is kept at each delta, as the SDK holds its id from the first one: a question asked after the
// visitor stopped the answer names the text streamed until then.
async function stream(
  answer: WalletAnswer, write: EventWriter, context: AnswerContext, answered: AnsweredMessages,
): Promise<void> {
  const send = eventSender(write, context);
  const id = `msg_${context.id}`;
  send('response.created', { response: responseObject(context, (await answer.started).model) });
  let streamed: string | undefined;
  for await (const delta of answer.texts()) {
    if (streamed === undefined) {
      const part = { type: 'output_text', text: '', annotations: [] };
      const item = { ...messageItem(id, ''), status: 'in_progress', content: [] };
      send('response.output_item.added', { output_index: 0, item });
      send('response.content_part.added', { item_id: id, output_index: 0, content_index: 0, part });
    }
    streamed = (streamed ?? '') + delta;
    answered.write(id, streamed);
    send('response.output_text.delta', { item_id: id, output_index: 0, content_index: 0, delta, logprobs: [] });
  }
  const response = await answer.result;
  if (streamed !== undefined) {
    answered.write(id, response.message.content);
    writeMessageEnd(send, id, response.message.content);
  }
  const offset = streamed === undefined ? 0 : 1;
  (response.message.toolCalls ?? []).forEach((call, index) => writeFunctionCall(send, call, index + offset));
  const final = responseObject(context, response.model, response, outputItems(context, response));
  send(final.status === 'completed' ? 'response.completed' : 'response.incomplete', { response: final });
}

function body(response: ChatResponse, context: AnswerContext, answered: AnsweredMessages) {
  if (response.message.content) {
    answered.write(`msg_${context.id}`, response.message.content);
  }
  return responseObject(context, response.model, response, outputItems(context, response));
}

function errorBody(error: WalletRequestError) {
  return { error: { message: error.message, type: errorType(error.status), param: null, code: error.code ?? null } };
}

function streamError(error: WalletRequestError, context: AnswerContext): StreamError {
  return {
    data: {
      type: 'error', sequence_number: nextSequence.get(context) ?? 0, code: errorType(error.status),
      message: error.message, param: null,
    },
    event: 'error',
  };
}

/** The protocol for one fetch, which keeps the messages it answers. */
export function createOpenAiResponses(): WireProtocol {
  const answered = new AnsweredMessages();
  return {
    read: (raw) => read(raw, answered),
    stream: (answer, write, context) => stream(answer, write, context, answered),
    body: (response, context) => body(response, context, answered),
    error: errorBody,
    streamError,
  };
}
