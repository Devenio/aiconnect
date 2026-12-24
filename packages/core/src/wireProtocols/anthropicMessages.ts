// The Anthropic Messages protocol, as the Anthropic SDK, the Vercel AI SDK's `anthropic()` models
// and LangChain's ChatAnthropic speak it. Streamed answers go as named events: `message_start`, a
// content block per text and per tool call, then `message_delta` with the stop reason and the
// usage. `message_start` names the model of the account that answers, which the wallet tells
// before the first text, and counts nothing yet, since the wallet reports usage once the answer ends. A tool result
// carries its text and its images. A system message among the messages keeps the site's instructions at its place,
// and one marked `clear_at: next_user_message` is left out once a user message follows it, as Anthropic reads it.
// HONOURED lists the top level fields the reader takes into the request, the output format with a check of its value.
// IGNORED lists the fields it leaves out: those that change neither the shape nor the content of the answer, and
// `thinking` and `top_k`, which tune how the model reasons and samples with settings the wallet's chat format has no
// place for. The `effort` inside `output_config` is left out for the same reason. Any other field gets a 400 that
// names it, a field Anthropic adds later too, until someone adds it to one of the lists.

import { dataUrl, encodeBase64Text, instructionsText, textOf } from '../chatContent.ts';
import type {
  ChatMessage, ChatResponse, ContentPart, FinishReason, JsonSchema, ResponseFormat, ToolCall, ToolChoice,
  ToolDefinition, ToolResultPart, Usage,
} from '../types.ts';
import { toolError } from '../toolError.ts';
import { toolResultText } from '../toolResults.ts';
import { WalletRequestError } from '../walletProvider.ts';
import type { EventWriter } from './eventStream.ts';
import type { WalletAnswer } from './walletAnswer.ts';
import {
  EMPTY_PARAMETERS, declaredToolChoice, errorType, filePart, invalidField, objectField, objectList, optionalText,
  refuseUnlistedFields, requiredObject, toolNameOf, toolResultContent, unsupported, userContent,
} from './wireProtocol.ts';
import type { AnswerContext, RequestFields, WireProtocol, WireRequest } from './wireProtocol.ts';

interface WireBlock {
  type: string;
  text?: string;
  source?: { type: string; media_type?: string; data?: string; url?: string };
  title?: string;
  id?: string;
  name?: string;
  input?: Record<string, unknown>;
  tool_use_id?: string;
  content?: string | WireBlock[];
  is_error?: boolean;
}

interface WireMessage {
  role: 'user' | 'assistant' | 'system';
  content: string | WireBlock[];
  clear_at?: string;
}

interface WireTool {
  type?: string;
  name: string;
  description?: string;
  input_schema?: JsonSchema;
}

interface OutputFormat {
  type: string;
  schema?: JsonSchema;
}

interface MessagesBody {
  system?: string | WireBlock[];
  messages?: WireMessage[];
  tools?: WireTool[];
  tool_choice?: { type: string; name?: string; disable_parallel_tool_use?: boolean };
  output_config?: { format?: OutputFormat | null };
  output_format?: OutputFormat | null;
  max_tokens?: number;
  temperature?: number;
  top_p?: number;
  stop_sequences?: string[];
  stream?: boolean;
}

// The fields of the Messages reference (https://docs.anthropic.com/en/api/messages) the reader takes. `output_format`
// is the beta name of `output_config.format`.
const HONOURED = new Set([
  'messages', 'system', 'tools', 'tool_choice', 'output_config', 'output_format', 'max_tokens', 'temperature', 'top_p',
  'stop_sequences', 'stream',
]);

// The model is the one the visitor picked for the site in the wallet. The next fields tag, bill, cache, place or speed
// up the request on Anthropic's side. `thinking` gives the model a budget of tokens to think, and `top_k` narrows its
// sampling: the model answers on the thinking effort the visitor set in the wallet and on its account's defaults, and
// its answer holds no thinking blocks. `thread` asks Anthropic to keep the conversation (see `readThread`).
const IGNORED = new Set([
  'model', 'metadata', 'service_tier', 'cache_control', 'inference_geo', 'speed', 'thinking', 'top_k', 'thread',
]);

// The refusal of a request that continues a thread. AiConnect.fetch writes an error from its message and its status
// (walletFetch.ts), so the error body tells this one by its message.
const THREAD_NOT_FOUND = 'AI Wallet keeps no thread: send the whole conversation again';

const FIELDS: RequestFields = { honoured: HONOURED, ignored: IGNORED };

const STOP_REASONS: Record<FinishReason, string> = {
  stop: 'end_turn',
  length: 'max_tokens',
  toolCalls: 'tool_use',
  contentFilter: 'refusal',
};

// Thinking blocks hold the provider's own reasoning, which another account cannot read.
const SKIPPED_BLOCKS = new Set(['thinking', 'redacted_thinking']);

const TOOL_CHOICES: Record<string, ToolChoice> = { auto: 'auto', any: 'required', none: 'none' };

// Zero counts, sent by `message_start` before the final counts of `message_delta`, and for an answer whose provider
// counted nothing.
const NOTHING_COUNTED = { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0 };

// Every block passes here before a reader quotes its type in a refusal, so a type that is not a text gets the 400 that
// names the field.
function blocksOf(content: string | WireBlock[] | undefined, field = 'content'): WireBlock[] {
  if (typeof content === 'string') {
    return content ? [{ type: 'text', text: content }] : [];
  }
  const blocks = objectList(content, field);
  return blocks.filter((block) => !SKIPPED_BLOCKS.has(optionalText(block.type, `${field}.type`) ?? ''));
}

function imageUrl(source: NonNullable<WireBlock['source']>): string {
  if (source.type === 'base64' && source.media_type && source.data) {
    return dataUrl({ mediaType: source.media_type, data: source.data });
  }
  if (source.type === 'url' && source.url) {
    return source.url;
  }
  throw unsupported(`${source.type} image sources`);
}

// A document block: a PDF or a text file given as base64, or a text file given as its text.
function documentPart(block: WireBlock): ContentPart {
  const source = block.source;
  if (source?.type === 'base64' && source.media_type && source.data) {
    return filePart(dataUrl({ mediaType: source.media_type, data: source.data }), block.title);
  }
  if (source?.type === 'text' && typeof source.data === 'string') {
    const mediaType = source.media_type ?? 'text/plain';
    return filePart(dataUrl({ mediaType, data: encodeBase64Text(source.data) }), block.title);
  }
  throw unsupported(`${source?.type ?? 'untyped'} document sources`);
}

function partOf(block: WireBlock): ContentPart {
  if (block.type === 'text') {
    return { type: 'text', text: block.text ?? '' };
  }
  if (block.type === 'image' && block.source) {
    return { type: 'image', url: imageUrl(block.source) };
  }
  if (block.type === 'document') {
    return documentPart(block);
  }
  throw unsupported(`${block.type} content`);
}

// A search result: the passages a search found, with their title and their source. The chat format has no part for
// it, so it reads as one JSON document, as McpToolSource writes a block it has no part for (mcpToolResult.ts), and
// the model reads where each passage comes from. Its `citations` setting is left out, as a document block's is.
function searchResultPart(block: WireBlock): ContentPart {
  const passages = blocksOf(block.content, 'search_result.content').map((passage) => {
    if (passage.type !== 'text') {
      throw unsupported(`${passage.type} content inside a search result`);
    }
    return optionalText(passage.text, 'search_result.content.text') ?? '';
  });
  const title = optionalText(block.title, 'search_result.title');
  const source = optionalText((block as { source?: unknown }).source, 'search_result.source');
  return { type: 'text', text: JSON.stringify({ type: 'search_result', title, source, content: passages.join('\n') }) };
}

// A block of a user turn or of a tool result, where Anthropic takes a search result as well.
function userPartOf(block: WireBlock): ContentPart {
  return block.type === 'search_result' ? searchResultPart(block) : partOf(block);
}

// A failed tool's result, with the tool error's prefix before its text and its images after.
function failedResult(result: string | ToolResultPart[]): string | ToolResultPart[] {
  if (typeof result === 'string') {
    return toolError(result);
  }
  return [{ type: 'text', text: toolError(toolResultText(result)) }, ...result.filter((part) => part.type === 'image')];
}

// A user turn carries the results of the previous tool calls first, then what the user wrote.
function readUser(blocks: WireBlock[], names: Map<string, string>): ChatMessage[] {
  const results = blocks.filter((block) => block.type === 'tool_result').map((block): ChatMessage => {
    const toolCallId = block.tool_use_id ?? '';
    const result = toolResultContent(blocksOf(block.content).map(userPartOf));
    // A result the SDK marks as an error reads as the conversation loop writes a failed tool's.
    const content = block.is_error ? failedResult(result) : result;
    return { role: 'tool', toolCallId, name: toolNameOf(names, toolCallId), content };
  });
  const parts = blocks.filter((block) => block.type !== 'tool_result').map(userPartOf);
  return parts.length ? [...results, { role: 'user', content: userContent(parts) }] : results;
}

function readAssistant(blocks: WireBlock[], names: Map<string, string>): ChatMessage {
  const toolCalls: ToolCall[] = blocks.filter((block) => block.type === 'tool_use').map((block) => ({
    id: block.id ?? '', name: block.name ?? '', arguments: block.input ?? {},
  }));
  toolCalls.forEach((call) => names.set(call.id, call.name));
  const content = textOf(blocks.filter((block) => block.type !== 'tool_use').map(partOf));
  return { role: 'assistant', content, ...(toolCalls.length ? { toolCalls } : {}) };
}

function readMessage(message: WireMessage, names: Map<string, string>): ChatMessage[] {
  switch (message.role) {
    case 'assistant':
      return [readAssistant(blocksOf(message.content), names)];
    case 'system': {
      // The AI SDK's anthropic() sends each system message after the first here; one setting only effort is empty.
      const instructions = instructionsText(blocksOf(message.content).map(partOf));
      return instructions ? [{ role: 'system', content: instructions }] : [];
    }
    default:
      return readUser(blocksOf(message.content), names);
  }
}

function readMessages(body: MessagesBody): ChatMessage[] {
  const names = new Map<string, string>();
  const system = instructionsText(blocksOf(body.system, 'system').map(partOf));
  const messages = objectList(body.messages, 'messages');
  // Anthropic stops reading a system message marked `clear_at: next_user_message` once a user message follows it, so
  // an instruction meant for one turn reaches the model on that turn only.
  const lastUser = messages.findLastIndex((message) => message.role === 'user');
  const conversation = messages.flatMap((message, index) => (
    message.role === 'system' && message.clear_at === 'next_user_message' && index < lastUser
      ? []
      : readMessage(message, names)));
  return system ? [{ role: 'system', content: system }, ...conversation] : conversation;
}

function readTools(tools?: WireTool[] | null): ToolDefinition[] | undefined {
  if (tools === undefined || tools === null) {
    return undefined;
  }
  return objectList(tools, 'tools').map((tool) => {
    if (tool.type && tool.type !== 'custom') {
      throw unsupported(`the ${tool.type} tool`);
    }
    return { name: tool.name, description: tool.description ?? '', inputSchema: tool.input_schema ?? EMPTY_PARAMETERS };
  });
}

// A choice Anthropic itself would refuse, such as a `tool` choice without its name, is refused, where it read as no
// choice and the model chose freely.
function readToolChoice(choice: MessagesBody['tool_choice']): ToolChoice | undefined {
  if (!choice) {
    return undefined;
  }
  if (typeof choice.type !== 'string') {
    throw unsupported('a tool choice without a type');
  }
  if (choice.type === 'tool') {
    if (!choice.name) {
      throw unsupported('a tool choice of type tool without a name');
    }
    if (typeof choice.name !== 'string') {
      throw invalidField('tool_choice.name', 'a text');
    }
    return { name: choice.name };
  }
  if (!Object.hasOwn(TOOL_CHOICES, choice.type)) {
    throw unsupported(`a ${choice.type} tool choice`);
  }
  return TOOL_CHOICES[choice.type];
}

// Anthropic takes one output format, an answer in JSON that follows a schema, and answers 400 to any other type.
function readFormat(body: MessagesBody): ResponseFormat | undefined {
  const outputConfig = objectField(body.output_config, 'output_config');
  const beta = outputConfig?.format === undefined || outputConfig.format === null;
  const field = beta ? 'output_format' : 'output_config.format';
  const format = objectField(beta ? body.output_format : outputConfig.format, field);
  if (!format) {
    return undefined;
  }
  if (typeof format.type !== 'string') {
    throw unsupported('an output format without a type');
  }
  if (format.type !== 'json_schema') {
    throw unsupported(`the ${format.type} output format`);
  }
  return { type: 'json', schema: requiredObject(format.schema, `${field}.schema`) };
}

// The Anthropic SDK's toolRunner keeps the conversation in a thread: its first request creates one, and the next ones
// continue it with only the new messages. A request that creates a thread still holds the whole conversation, so
// it is read as it is. The wallet keeps no thread, so a request that continues one gets the answer Anthropic gives for
// a thread it lost, a 404 whose `error_code` is `thread_not_found`, and the SDK sends the whole conversation again.
function readThread(value: { type?: unknown } | null | undefined): void {
  const thread = objectField(value, 'thread');
  const type = optionalText(thread?.type, 'thread.type');
  if (type === 'continue') {
    throw new WalletRequestError(THREAD_NOT_FOUND, 404);
  }
  if (thread && type !== 'create') {
    throw unsupported(`a thread of type ${type ?? 'none'}`);
  }
}

function read(raw: Record<string, unknown>): WireRequest {
  refuseUnlistedFields(raw, FIELDS);
  readThread(raw.thread as { type?: unknown } | null | undefined);
  const body = raw as MessagesBody;
  const messages = readMessages(body);
  const tools = readTools(body.tools);
  const toolChoice = objectField(body.tool_choice, 'tool_choice');
  return {
    request: {
      messages,
      tools,
      options: {
        maxTokens: body.max_tokens,
        temperature: body.temperature,
        topP: body.top_p,
        stop: body.stop_sequences,
        toolChoice: declaredToolChoice(tools, readToolChoice(toolChoice)),
        // Anthropic asks for at most one tool use through the tool choice.
        parallelToolCalls: toolChoice?.disable_parallel_tool_use ? false : undefined,
        responseFormat: readFormat(body),
      },
    },
    stream: body.stream === true,
  };
}

// The protocol counts cached input apart from the rest. A message and its `message_delta` always carry the
// counts: the Anthropic SDK adds the delta's to the message it builds, and the Vercel AI SDK refuses either
// without them, so an answer whose provider counted nothing counts zero.
function wireUsage(usage: Usage | undefined) {
  if (!usage) {
    return NOTHING_COUNTED;
  }
  return {
    input_tokens: usage.inputTokens - usage.cachedInputTokens,
    output_tokens: usage.outputTokens,
    cache_read_input_tokens: usage.cachedInputTokens,
  };
}

function contentBlocks({ message }: ChatResponse) {
  const text = message.content ? [{ type: 'text', text: message.content }] : [];
  const uses = (message.toolCalls ?? []).map((call) => ({
    type: 'tool_use', id: call.id, name: call.name, input: call.arguments,
  }));
  return [...text, ...uses];
}

function messageObject(context: AnswerContext, model: string, content: unknown[], response?: ChatResponse) {
  return {
    id: `msg_${context.id}`,
    type: 'message',
    role: 'assistant',
    model,
    content,
    stop_reason: response ? STOP_REASONS[response.finishReason] : null,
    stop_sequence: null,
    usage: response ? wireUsage(response.usage) : NOTHING_COUNTED,
  };
}

function writeToolUse(write: EventWriter, call: ToolCall, index: number): void {
  const contentBlock = { type: 'tool_use', id: call.id, name: call.name, input: {} };
  const delta = { type: 'input_json_delta', partial_json: JSON.stringify(call.arguments) };
  write.send({ type: 'content_block_start', index, content_block: contentBlock }, 'content_block_start');
  write.send({ type: 'content_block_delta', index, delta }, 'content_block_delta');
  write.send({ type: 'content_block_stop', index }, 'content_block_stop');
}

async function stream(answer: WalletAnswer, write: EventWriter, context: AnswerContext): Promise<void> {
  const { model } = await answer.started;
  write.send({ type: 'message_start', message: messageObject(context, model, []) }, 'message_start');
  let streamed = false;
  for await (const text of answer.texts()) {
    if (!streamed) {
      const contentBlock = { type: 'text', text: '' };
      write.send({ type: 'content_block_start', index: 0, content_block: contentBlock }, 'content_block_start');
      streamed = true;
    }
    write.send({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }, 'content_block_delta');
  }
  const response = await answer.result;
  if (streamed) {
    write.send({ type: 'content_block_stop', index: 0 }, 'content_block_stop');
  }
  const offset = streamed ? 1 : 0;
  (response.message.toolCalls ?? []).forEach((call, index) => writeToolUse(write, call, index + offset));
  const delta = { stop_reason: STOP_REASONS[response.finishReason], stop_sequence: null };
  write.send({ type: 'message_delta', delta, usage: wireUsage(response.usage) }, 'message_delta');
  write.send({ type: 'message_stop' }, 'message_stop');
}

function body(response: ChatResponse, context: AnswerContext) {
  return messageObject(context, response.model, contentBlocks(response), response);
}

// The error types Anthropic names for statuses OpenAI has no type for, from https://platform.claude.com/docs/en/api/errors.
// The wallet passes on the provider's own status, so an overloaded provider's 529 reads as `overloaded_error`, the only
// sign of it in a stream's error event, which carries no status.
const ANTHROPIC_ERROR_TYPES: Record<number, string> = {
  402: 'billing_error',
  409: 'conflict_error',
  413: 'request_too_large',
  504: 'timeout_error',
  529: 'overloaded_error',
};

function errorBody(error: WalletRequestError) {
  const type = ANTHROPIC_ERROR_TYPES[error.status] ?? errorType(error.status);
  if (error.message === THREAD_NOT_FOUND) {
    return { type: 'error', error: { type, message: error.message, details: { error_code: 'thread_not_found' } } };
  }
  return { type: 'error', error: { type, message: error.message } };
}

export const anthropicMessages: WireProtocol = {
  read,
  stream,
  body,
  error: errorBody,
  streamError: (error) => ({ data: errorBody(error), event: 'error' }),
};
