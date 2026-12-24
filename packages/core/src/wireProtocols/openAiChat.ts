// The OpenAI chat completions protocol, as the OpenAI SDK, LangChain's ChatOpenAI, LlamaIndex and
// the Vercel AI SDK's `openai.chat()` speak it. Streamed answers go as `chat.completion.chunk`
// events ending with `[DONE]`; tool calls and the finish reason come on the last chunks.
// HONOURED lists the top level fields the reader takes into the request, some of them with a check of their value.
// IGNORED lists the fields it leaves out: those that change neither the shape nor the content of the answer, and the
// generation settings the wallet's chat format has no place for, such as `seed`, the penalties and `reasoning_effort`,
// which the model answers without. Any other field gets a 400 that names it, a field OpenAI adds later too, until
// someone adds it to one of the lists.

import { instructionsText, textOf } from '../chatContent.ts';
import type {
  ChatMessage, ChatResponse, ContentPart, FinishReason, JsonSchema, ResponseFormat, ToolCall, ToolChoice,
  ToolDefinition, Usage,
} from '../types.ts';
import { toolResultText } from '../toolResults.ts';
import type { WalletRequestError } from '../walletProvider.ts';
import type { EventWriter } from './eventStream.ts';
import type { WalletAnswer } from './walletAnswer.ts';
import {
  EMPTY_PARAMETERS, LOGPROBS, allowedToolUse, declaredToolChoice, errorType, filePart, invalidField, objectField,
  objectList, optionalNumber, optionalText, refuseUnlistedFields, requestToolArguments, requiredObject, toolMode,
  toolNameOf, unsupported, userContent,
} from './wireProtocol.ts';
import type { AnswerContext, RequestFields, ToolUse, WireProtocol, WireRequest } from './wireProtocol.ts';

interface WirePart {
  type: string;
  text?: string;
  refusal?: string;
  image_url?: string | { url: string };
  file?: { file_data?: string; filename?: string; file_id?: string };
}

interface WireToolCall {
  id: string;
  function: { name: string; arguments?: string };
}

interface WireMessage {
  role: string;
  content?: string | WirePart[] | null;
  refusal?: string | null;
  tool_calls?: WireToolCall[];
  tool_call_id?: string;
}

interface WireTool {
  type: string;
  function?: { name: string; description?: string | null; parameters?: JsonSchema | null };
}

// One entry of `allowed_tools`, which names a function as `tool_choice` does.
interface AllowedTool {
  type: string;
  function?: { name?: string };
}

interface AllowedTools {
  mode?: string;
  tools?: AllowedTool[];
}

interface WireFormat {
  type: string;
  json_schema?: { name?: string; schema?: JsonSchema; strict?: boolean };
}

interface ChatBody {
  messages?: WireMessage[];
  tools?: WireTool[];
  tool_choice?: string | { type?: string; function?: { name?: string }; allowed_tools?: AllowedTools } | null;
  response_format?: WireFormat;
  max_tokens?: number;
  max_completion_tokens?: number;
  temperature?: number;
  logprobs?: boolean;
  top_p?: number;
  stop?: string | string[];
  n?: number;
  modalities?: string[];
  parallel_tool_calls?: boolean;
  stream?: boolean;
  stream_options?: { include_usage?: boolean };
}

// The fields of the chat completions reference (https://platform.openai.com/docs/api-reference/chat/create) the reader
// takes. `logprobs`, `n` and `modalities` are taken at the values the wallet answers: no likelihoods, one choice, text.
const HONOURED = new Set([
  'messages', 'tools', 'tool_choice', 'parallel_tool_calls', 'response_format', 'max_tokens', 'max_completion_tokens',
  'temperature', 'top_p', 'stop', 'stream', 'stream_options', 'logprobs', 'n', 'modalities',
]);

// The model is the one the visitor picked for the site in the wallet. The next fields name, store, cache, bill or
// speed up the request on OpenAI's side: `prediction` gives text OpenAI expects in the answer, so it answers sooner.
// The last ones tune the sampling and the reasoning of the model, which answers on its account's defaults and on the
// thinking effort the visitor set in the wallet, since the chat format carries none of them.
const IGNORED = new Set([
  'model', 'user', 'safety_identifier', 'metadata', 'store', 'service_tier', 'prompt_cache_key',
  'prompt_cache_retention', 'prompt_cache_options', 'prediction',
  'seed', 'frequency_penalty', 'presence_penalty', 'logit_bias', 'reasoning_effort', 'verbosity',
]);

const FIELDS: RequestFields = { honoured: HONOURED, ignored: IGNORED };

const FINISH_REASONS: Record<FinishReason, string> = {
  stop: 'stop',
  length: 'length',
  toolCalls: 'tool_calls',
  contentFilter: 'content_filter',
};

function partOf(part: WirePart): ContentPart {
  if (part.type === 'text') {
    return { type: 'text', text: part.text ?? '' };
  }
  if (part.type === 'refusal') {
    return { type: 'text', text: part.refusal ?? '' };
  }
  if (part.type === 'image_url' && part.image_url) {
    return { type: 'image', url: typeof part.image_url === 'string' ? part.image_url : part.image_url.url };
  }
  if (part.type === 'file' && part.file) {
    return filePart(part.file.file_data, part.file.filename);
  }
  throw unsupported(`${part.type} content`);
}

function partsOf(content: WireMessage['content']): ContentPart[] {
  if (typeof content === 'string') {
    return content ? [{ type: 'text', text: content }] : [];
  }
  return objectList(content, 'content').map(partOf);
}

// A chat completions tool message holds text only (`ChatCompletionToolMessageParam` in the OpenAI SDK), so OpenAI
// itself refuses an image there. An app gives a tool's images to the model in a user message after the tool messages.
function toolMessageText(parts: ContentPart[]): string {
  if (parts.some((part) => part.type === 'image')) {
    throw unsupported('images inside a chat completions tool message, which holds text only; send them in a user '
      + 'message after the tool messages');
  }
  if (parts.some((part) => part.type === 'file')) {
    throw unsupported('files inside tool results');
  }
  return toolResultText(parts);
}

function assistantMessage(message: WireMessage, names: Map<string, string>): ChatMessage {
  const toolCalls: ToolCall[] = objectList(message.tool_calls, 'tool_calls').map((call) => {
    if (typeof call.function !== 'object' || call.function === null) {
      throw invalidField('tool_calls.function', 'an object');
    }
    return { id: call.id, name: call.function.name, arguments: requestToolArguments(call.function.arguments) };
  });
  toolCalls.forEach((call) => names.set(call.id, call.name));
  // A refused answer comes back with its words in `refusal` and no content. They stay in the conversation, as the
  // words of a refusal part do, so the model reads what it answered.
  const content = textOf(partsOf(message.content)) || (message.refusal ?? '');
  return { role: 'assistant', content, ...(toolCalls.length ? { toolCalls } : {}) };
}

function readMessages(messages: WireMessage[]): ChatMessage[] {
  const names = new Map<string, string>();
  return messages.map((message): ChatMessage => {
    const role = optionalText(message.role, 'messages.role');
    switch (role) {
      case 'system':
      case 'developer':
        return { role: 'system', content: instructionsText(partsOf(message.content)) };
      case 'user':
        return { role: 'user', content: userContent(partsOf(message.content)) };
      case 'assistant':
        return assistantMessage(message, names);
      case 'tool': {
        const toolCallId = message.tool_call_id ?? '';
        const content = toolMessageText(partsOf(message.content));
        return { role: 'tool', toolCallId, name: toolNameOf(names, toolCallId), content };
      }
      default:
        throw unsupported(`${role} messages`);
    }
  });
}

function readTools(tools?: WireTool[] | null): ToolDefinition[] | undefined {
  if (tools === undefined || tools === null) {
    return undefined;
  }
  return objectList(tools, 'tools').map((tool) => {
    const type = optionalText(tool.type, 'tools.type');
    if (type !== 'function' || !tool.function) {
      throw unsupported(`${type} tools`);
    }
    const { name, description, parameters } = tool.function;
    return { name, description: description ?? '', inputSchema: parameters ?? EMPTY_PARAMETERS };
  });
}

function readToolChoice(choice: ChatBody['tool_choice']): ToolChoice | undefined {
  if (!choice) {
    return undefined;
  }
  if (typeof choice !== 'object') {
    return toolMode(choice);
  }
  if ((choice.type && choice.type !== 'function') || !choice.function?.name) {
    throw unsupported(`a ${choice.type ?? 'nameless'} tool choice`);
  }
  if (typeof choice.function.name !== 'string') {
    throw invalidField('tool_choice.function.name', 'a text');
  }
  return { name: choice.function.name };
}

// `allowed_tools` names the functions the model may call, in the mode `auto` or `required`.
function readAllowedTools(allowed: AllowedTools | undefined, tools: ToolDefinition[] | undefined): ToolUse {
  const mode = optionalText(allowed?.mode, 'allowed_tools.mode');
  if (mode !== 'auto' && mode !== 'required') {
    throw unsupported(`the ${mode ?? 'missing'} mode of allowed_tools`);
  }
  const names = objectList(allowed?.tools, 'allowed_tools.tools').map((entry) => {
    if (optionalText(entry.type, 'allowed_tools.tools.type') !== 'function') {
      throw unsupported(`${entry.type} tools in allowed_tools`);
    }
    const name = optionalText(entry.function?.name, 'allowed_tools.tools.function.name');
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

function readToolUse(chat: ChatBody): ToolUse {
  const tools = readTools(chat.tools);
  const choice = chat.tool_choice;
  if (choice && typeof choice === 'object' && optionalText(choice.type, 'tool_choice.type') === 'allowed_tools') {
    return readAllowedTools(choice.allowed_tools, tools);
  }
  return { tools, toolChoice: declaredToolChoice(tools, readToolChoice(choice)) };
}

// OpenAI takes three response formats: text, a JSON object and JSON held to a schema. Any other type
// decides a shape of answer the wallet cannot give, so it is refused rather than read as JSON.
function readFormat(format?: WireFormat): ResponseFormat | undefined {
  if (!format) {
    return undefined;
  }
  if (typeof format.type !== 'string') {
    throw invalidField('response_format.type', 'a text');
  }
  if (format.type === 'text') {
    return undefined;
  }
  if (format.type === 'json_object') {
    return { type: 'json' };
  }
  if (format.type === 'json_schema') {
    const jsonSchema = requiredObject(format.json_schema, 'response_format.json_schema');
    // OpenAI leaves the schema inside it optional, so one left out stays accepted.
    objectField(jsonSchema.schema, 'response_format.json_schema.schema');
    return { type: 'json', ...jsonSchema };
  }
  throw unsupported(`the ${format.type} response format`);
}

// The single check of a request's fields. The checks of a value come first, since their message says what to ask
// instead.
function refuseUntakenFields(body: Record<string, unknown>): void {
  const chat = body as ChatBody;
  if (chat.logprobs) {
    throw unsupported(LOGPROBS);
  }
  if ((optionalNumber(chat.n, 'n') ?? 1) > 1) {
    throw unsupported('several choices per request');
  }
  // The wallet answers in text: an answer asked for in audio would come back without its audio.
  const spoken = chat.modalities?.find((modality) => modality !== 'text');
  if (spoken) {
    throw unsupported(`answers in ${spoken}; ask for text and turn it into speech on the page`);
  }
  refuseUnlistedFields(body, FIELDS);
}

function read(body: Record<string, unknown>): WireRequest {
  refuseUntakenFields(body);
  const chat = body as ChatBody;
  const { tools, toolChoice } = readToolUse(chat);
  return {
    request: {
      messages: readMessages(objectList(chat.messages, 'messages')),
      tools,
      options: {
        maxTokens: chat.max_completion_tokens ?? chat.max_tokens,
        temperature: chat.temperature,
        topP: chat.top_p,
        stop: typeof chat.stop === 'string' ? [chat.stop] : chat.stop,
        toolChoice,
        parallelToolCalls: chat.parallel_tool_calls,
        responseFormat: readFormat(chat.response_format),
      },
    },
    stream: chat.stream === true,
    includeUsage: chat.stream_options?.include_usage === true,
  };
}

function wireUsage(usage: Usage) {
  return {
    prompt_tokens: usage.inputTokens,
    completion_tokens: usage.outputTokens,
    total_tokens: usage.inputTokens + usage.outputTokens,
    prompt_tokens_details: { cached_tokens: usage.cachedInputTokens },
  };
}

function wireToolCall(call: ToolCall) {
  return { id: call.id, type: 'function', function: { name: call.name, arguments: JSON.stringify(call.arguments) } };
}

function chunk(context: AnswerContext, model: string, delta: Record<string, unknown>, finish: string | null = null) {
  return {
    id: `chatcmpl-${context.id}`,
    object: 'chat.completion.chunk',
    created: context.created,
    model,
    choices: [{ index: 0, delta, finish_reason: finish, logprobs: null }],
  };
}

async function stream(answer: WalletAnswer, write: EventWriter, context: AnswerContext): Promise<void> {
  const answering = (await answer.started).model;
  write.send(chunk(context, answering, { role: 'assistant', content: '' }));
  for await (const text of answer.texts()) {
    write.send(chunk(context, answering, { content: text }));
  }
  const { message, finishReason, model, usage } = await answer.result;
  // One chunk per call, as OpenAI streams them.
  (message.toolCalls ?? []).forEach((call, index) => {
    write.send(chunk(context, model, { tool_calls: [{ index, ...wireToolCall(call) }] }));
  });
  write.send(chunk(context, model, {}, FINISH_REASONS[finishReason]));
  if (context.wire.includeUsage && usage) {
    write.send({ ...chunk(context, model, {}), choices: [], usage: wireUsage(usage) });
  }
  write.send('[DONE]');
}

function body({ message, finishReason, model, usage }: ChatResponse, context: AnswerContext) {
  const toolCalls = message.toolCalls?.length ? message.toolCalls.map(wireToolCall) : undefined;
  return {
    id: `chatcmpl-${context.id}`,
    object: 'chat.completion',
    created: context.created,
    model,
    choices: [{
      index: 0,
      message: { role: 'assistant', content: message.content || null, refusal: null, tool_calls: toolCalls },
      finish_reason: FINISH_REASONS[finishReason],
      logprobs: null,
    }],
    usage: usage ? wireUsage(usage) : undefined,
  };
}

function errorBody(error: WalletRequestError) {
  return { error: { message: error.message, type: errorType(error.status), param: null, code: error.code ?? null } };
}

export const openAiChat: WireProtocol = {
  read,
  stream,
  body,
  error: errorBody,
  streamError: (error) => ({ data: errorBody(error) }),
};
