// The OpenAI chat completions protocol as a web account speaks it: the chat format written as a request
// body, and the streamed chunks gathered back into one answer, its tool calls rebuilt from their deltas, matched
// by their index or, from a provider that numbers none, by their id, and their arguments read by the parser the
// wire protocols share. A call the provider gives no id, or an id an earlier call of the conversation used, gets the
// first of `call_0`, `call_1` and so on that the conversation does not hold (callIds.ts).
// OpenRouter and TensorPass's plan gateway both answer in it. A tool message holds text only in OpenAI's protocol, so
// the text of a tool result that holds images stays in its tool message, and its images follow the run of tool
// messages in one user message, each result's images under a line naming its call.

import type {
  ChatMessage, ChatRequest, ChatResponse, ContentPart, FinishReason, ResponseFormat, ToolCall, ToolChoice,
  ToolDefinition, ToolMessage, Usage,
} from '../types.ts';
import { withUniqueCallIds } from '../callIds.ts';
import { parseToolArguments } from '../toolArguments.ts';
import { toolResultText } from '../toolResults.ts';

// The name OpenAI requires on a JSON schema, for a site that gave its schema none.
const SCHEMA_NAME = 'answer';

const FINISH_REASONS: Record<string, FinishReason> = {
  stop: 'stop',
  length: 'length',
  tool_calls: 'toolCalls',
  function_call: 'toolCalls',
  content_filter: 'contentFilter',
};

// The reasons a provider gives for an answer it stopped before its end.
const CUT_REASONS = new Set(['length', 'content_filter']);

// OpenAI numbers each call with `index`. Gemini's OpenAI compatible stream leaves it out and sends each call whole.
interface ToolCallDelta {
  index?: number;
  id?: string;
  function?: { name?: string; arguments?: string };
}

interface WireUsage {
  prompt_tokens?: number;
  completion_tokens?: number;
  prompt_tokens_details?: { cached_tokens?: number };
}

export interface Chunk {
  model?: string;
  usage?: WireUsage;
  choices?: {
    delta?: { content?: string | null; refusal?: string | null; tool_calls?: ToolCallDelta[] };
    finish_reason?: string | null;
  }[];
}

// Each part as OpenAI's chat completions write it. OpenRouter and the plan read a file part as OpenAI does.
function wirePart(part: ContentPart): Record<string, unknown> {
  switch (part.type) {
    case 'text':
      return { type: 'text', text: part.text };
    case 'image':
      return { type: 'image_url', image_url: { url: part.url } };
    case 'file':
      return { type: 'file', file: { filename: part.name, file_data: part.url } };
  }
}

function wireContent(content: string | ContentPart[]) {
  return typeof content === 'string' ? content : content.map(wirePart);
}

function wireMessage(message: ChatMessage): Record<string, unknown> {
  if (message.role === 'tool') {
    const content = typeof message.content === 'string' ? message.content : toolResultText(message.content);
    return { role: 'tool', tool_call_id: message.toolCallId, content };
  }
  if (message.role === 'assistant' && message.toolCalls?.length) {
    return {
      role: 'assistant',
      content: message.content || null,
      tool_calls: message.toolCalls.map((call) => ({
        id: call.id,
        type: 'function',
        function: { name: call.name, arguments: JSON.stringify(call.arguments) },
      })),
    };
  }
  return { role: message.role, content: wireContent(message.content) };
}

// The images of a run of tool results, as the user message that follows it, or null for a run without images.
function toolImagesMessage(results: ToolMessage[]): Record<string, unknown> | null {
  const parts = results.flatMap(({ name, toolCallId, content }) => {
    const images = typeof content === 'string' ? [] : content.filter((part) => part.type === 'image');
    return images.length
      ? [{ type: 'text', text: `The images the tool ${name} returned (${toolCallId}):` }, ...images.map(wirePart)]
      : [];
  });
  return parts.length ? { role: 'user', content: parts } : null;
}

// The messages as the body writes them, each run of tool messages followed by the images of its results.
function wireMessages(messages: ChatMessage[]): Record<string, unknown>[] {
  const written: Record<string, unknown>[] = [];
  let run: ToolMessage[] = [];
  const endRun = () => {
    const images = toolImagesMessage(run);
    if (images) {
      written.push(images);
    }
    run = [];
  };
  for (const message of messages) {
    if (message.role === 'tool') {
      run.push(message);
    } else {
      endRun();
    }
    written.push(wireMessage(message));
  }
  endRun();
  return written;
}

function wireTool(tool: ToolDefinition): Record<string, unknown> {
  const { name, description, inputSchema } = tool;
  return { type: 'function', function: { name, description, parameters: inputSchema } };
}

function wireToolChoice(choice?: ToolChoice) {
  return typeof choice === 'object' ? { type: 'function', function: { name: choice.name } } : choice;
}

function wireResponseFormat(format?: ResponseFormat) {
  if (!format) {
    return undefined;
  }
  if (!format.schema) {
    return { type: 'json_object' };
  }
  const { name = SCHEMA_NAME, schema, strict } = format;
  return { type: 'json_schema', json_schema: { name, schema, strict } };
}

// Fields left undefined are dropped by the JSON encoding.
export function requestBody(model: string, request: ChatRequest): Record<string, unknown> {
  const options = request.options ?? {};
  return {
    model,
    stream: true,
    stream_options: { include_usage: true },
    messages: wireMessages(request.messages),
    tools: request.tools?.length ? request.tools.map(wireTool) : undefined,
    tool_choice: wireToolChoice(options.toolChoice),
    // Sent only with tools, since a provider refuses it without them.
    parallel_tool_calls: request.tools?.length ? options.parallelToolCalls : undefined,
    response_format: wireResponseFormat(options.responseFormat),
    max_tokens: options.maxTokens,
    temperature: options.temperature,
    top_p: options.topP,
    stop: options.stop?.length ? options.stop : undefined,
  };
}

// A tool call as its deltas arrive, with the number the provider gave it, if any.
interface PartialCall {
  index?: number;
  id: string;
  name: string;
  arguments: string;
}

// The answer as its chunks arrive: the text, the tool calls, the finish reason, the model and the usage
// the provider reports on its last chunk.
export class AnswerAssembly {
  content = '';
  model: string;
  private reason: string | undefined;
  private usage: WireUsage | undefined;
  private readonly partials: PartialCall[] = [];

  constructor(model: string) {
    this.model = model;
  }

  // Whether a chunk named how the answer finished. A stream that closes without one, and without `[DONE]`, was
  // cut off (openAiCompatibleSession.ts).
  hasFinishReason(): boolean {
    return this.reason !== undefined;
  }

  // Takes one chunk and returns the text it adds.
  add(chunk: Chunk): string {
    this.model = chunk.model || this.model;
    this.usage = chunk.usage ?? this.usage;
    const choice = chunk.choices?.[0];
    this.reason = choice?.finish_reason || this.reason;
    for (const delta of choice?.delta?.tool_calls ?? []) {
      const partial = this.partialOf(delta);
      partial.id ||= delta.id ?? '';
      partial.name += delta.function?.name ?? '';
      partial.arguments += delta.function?.arguments ?? '';
    }
    // OpenAI streams a refused answer's words in `refusal`, with no content.
    const text = choice?.delta?.content || choice?.delta?.refusal || '';
    this.content += text;
    return text;
  }

  // The call a delta continues: the one of its `index` when the provider numbers its calls, else the one of its
  // `id`. A delta with neither, or with a number or an id no call has yet, starts a call.
  private partialOf(delta: ToolCallDelta): PartialCall {
    const known = delta.index === undefined
      ? this.partials.find((partial) => delta.id && partial.id === delta.id)
      : this.partials.find((partial) => partial.index === delta.index);
    if (known) {
      return known;
    }
    const started: PartialCall = { index: delta.index, id: '', name: '', arguments: '' };
    this.partials.push(started);
    return started;
  }

  // An answer the token limit cut while it wrote tool calls keeps its text and the reason of the limit, and leaves the
  // calls out, since the arguments of the last one at least are unfinished. OpenAI and Anthropic answer such a cut as
  // a complete response, and the client raises the limit before it asks again: a 502 here made the OpenAI, Anthropic
  // and Vercel AI SDKs ask the visitor's account 3 times for the same cut. An answer the provider's filter stopped
  // leaves its calls out as well: Anthropic's refusal can come after a whole call has streamed, OpenRouter gives it as
  // `content_filter`, and a call cut before its arguments would read as a call with none. Throws for a tool call whose
  // arguments the shared parser refuses. `earlier` holds the messages the request carried, whose call ids the answer's
  // calls avoid.
  response(earlier: readonly ChatMessage[] = []): ChatResponse {
    const partials = CUT_REASONS.has(this.reason ?? '') ? [] : this.partials;
    const toolCalls: ToolCall[] = partials.map((partial, index) => ({
      id: partial.id || `call_${index}`, name: partial.name, arguments: parseToolArguments(partial.arguments),
    }));
    const finishReason = toolCalls.length ? 'toolCalls' : FINISH_REASONS[this.reason ?? ''] ?? 'stop';
    return {
      message: withUniqueCallIds(
        { role: 'assistant', content: this.content, ...(toolCalls.length ? { toolCalls } : {}) }, earlier),
      finishReason,
      model: this.model,
      usage: usageOf(this.usage),
    };
  }
}

function usageOf(usage: WireUsage | undefined): Usage | undefined {
  if (!usage) {
    return undefined;
  }
  return {
    inputTokens: usage.prompt_tokens ?? 0,
    outputTokens: usage.completion_tokens ?? 0,
    cachedInputTokens: usage.prompt_tokens_details?.cached_tokens ?? 0,
  };
}
