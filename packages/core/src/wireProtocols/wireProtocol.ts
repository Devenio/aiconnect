// What every protocol an AI SDK speaks provides to `AiConnect.fetch`: reading the SDK's request
// into the wallet's chat format, and writing the wallet's answer back the way the provider's own
// servers write it, streamed or whole, with errors in the provider's shape.

import { dataUrl, inlineData, isTextFile, PDF_TYPE } from '../chatContent.ts';
import { parseToolArguments } from '../toolArguments.ts';
import { toolResultText } from '../toolResults.ts';
import type {
  ChatRequest, ChatResponse, ContentPart, FilePart, JsonSchema, ToolChoice, ToolDefinition, ToolResultPart,
} from '../types.ts';
import { WalletRequestError } from '../walletProvider.ts';
import type { EventWriter } from './eventStream.ts';
import type { WalletAnswer } from './walletAnswer.ts';

export interface WireRequest {
  request: Pick<ChatRequest, 'messages' | 'tools' | 'options'>;
  stream: boolean;
  // OpenAI streams the usage only to a request that asks for it.
  includeUsage?: boolean;
}

// The answer being written: its id, its creation time in seconds and the request it answers. A
// stream reads the model that answers from the answer's start.
export interface AnswerContext {
  id: string;
  created: number;
  wire: WireRequest;
}

export interface StreamError {
  data: unknown;
  event?: string;
}

export interface WireProtocol {
  read(body: Record<string, unknown>, url: URL): WireRequest;
  stream(answer: WalletAnswer, write: EventWriter, context: AnswerContext): Promise<void>;
  body(response: ChatResponse, context: AnswerContext): unknown;
  error(error: WalletRequestError): unknown;
  // How the protocol reports a failure after the stream started; without it the stream breaks.
  streamError?(error: WalletRequestError, context: AnswerContext): StreamError;
}

// A function the SDK declares without parameters takes an empty object.
export const EMPTY_PARAMETERS: JsonSchema = { type: 'object', properties: {} };

const ERROR_TYPES: Record<number, string> = {
  400: 'invalid_request_error',
  401: 'authentication_error',
  403: 'permission_error',
  404: 'not_found_error',
  429: 'rate_limit_error',
};

// The error type OpenAI and Anthropic name for a status.
export function errorType(status: number): string {
  return ERROR_TYPES[status] ?? 'api_error';
}

// A wallet's answer holds its text, not the likelihood of each token, so a request for them would come back without
// them.
export const LOGPROBS = 'logprobs: its answers carry no token likelihoods';

export function unsupported(what: string): WalletRequestError {
  return new WalletRequestError(`AI Wallet does not take ${what}`, 400);
}

// The fields a reader takes: those it honours, and those it knowingly ignores. An ignored field either leaves the
// answer's shape and content unchanged, or tunes how the model generates (sampling, reasoning effort, safety filters)
// with a setting the wallet's chat format has no place for, so the account's model answers on its own defaults and on
// the thinking effort the visitor set in the wallet.
export interface RequestFields {
  honoured: ReadonlySet<string>;
  ignored: ReadonlySet<string>;
}

// A field set to null or to an empty list asks for nothing, as the providers read it.
function asksNothing(value: unknown): boolean {
  return value === undefined || value === null || (Array.isArray(value) && value.length === 0);
}

// Any other field is refused with a 400 that names it: the wallet would answer without what it asks, and a field a
// provider adds later gets the same 400 until a reader lists it. `parent` names the object holding a nested field, as
// `generationConfig` holds Gemini's settings.
export function refuseUnlistedFields(body: Record<string, unknown>, fields: RequestFields, parent?: string): void {
  const unlisted = Object.keys(body).find((field) => (
    !fields.honoured.has(field) && !fields.ignored.has(field) && !asksNothing(body[field])
  ));
  if (unlisted !== undefined) {
    throw unsupported(`the field ${parent ? `${parent}.${unlisted}` : unlisted}`);
  }
}

// A request whose field holds a value of the wrong shape, which the provider answers with a 400 naming the field.
export function invalidField(field: string, expected: string): WalletRequestError {
  return new WalletRequestError(`The field ${field} of the request is not ${expected}`, 400);
}

// A text the request may leave out, none when the field is missing or null. Any other value is refused with the 400
// that names the field: a refusal that quoted it threw a TypeError on a value that cannot become a text, a 500 the
// SDKs try again.
export function optionalText(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== 'string') {
    throw invalidField(field, 'a text');
  }
  return value;
}

// A number the request may leave out, none when the field is missing or null. A whole number written as a text, such as
// "1", is read as that number, as Google's JSON format lets an app write it. Any other value is refused with the 400
// that names the field: compared with a number, a value that cannot become one threw a TypeError, a 500 the SDKs try
// again.
export function optionalNumber(value: unknown, field: string): number | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value === 'string' && /^\d+$/.test(value)) {
    return Number(value);
  }
  if (typeof value !== 'number') {
    throw invalidField(field, 'a number');
  }
  return value;
}

function isObject(value: unknown): boolean {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// The objects of a list the request holds, none when the field is missing or null. Any other value is the app's
// mistake: read as a list it would throw a TypeError, a 500 the SDKs try again, and a string would read as its
// characters.
export function objectList<T>(value: T[] | null | undefined, field: string): T[] {
  if (value === undefined || value === null) {
    return [];
  }
  if (!Array.isArray(value) || !value.every(isObject)) {
    throw invalidField(field, 'a list of objects');
  }
  return value;
}

// The object a field of the request holds, none when the field is missing or null. Any other value is the app's
// mistake, such as an OpenAI tool choice `"auto"` sent to Anthropic: read as an object it has no fields, and its
// refusal would name an undefined type where it should name the field.
export function objectField<T>(value: T | null | undefined, field: string): T | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (!isObject(value)) {
    throw invalidField(field, 'an object');
  }
  return value;
}

// The object a field must hold, where a missing one is refused too: a `json_schema` format without its schema read as
// plain JSON, and the app got a 200 in a shape it did not ask for.
export function requiredObject<T>(value: T | null | undefined, field: string): T {
  const object = objectField(value, field);
  if (object === undefined) {
    throw invalidField(field, 'an object');
  }
  return object;
}

// A tool choice that names no tool: the mode a list of allowed tools comes with.
export type ToolMode = Extract<ToolChoice, string>;

const TOOL_MODES: ReadonlySet<unknown> = new Set<ToolMode>(['auto', 'none', 'required']);

// A tool choice given as a word, as OpenAI's protocols write it. Any other word is refused, as OpenAI refuses it:
// passed on, it reached the wallet as a choice the chat format does not hold, and a typing mistake in `required` let
// the model answer without the tool the app needed.
export function toolMode(choice: unknown): ToolMode {
  if (!TOOL_MODES.has(choice)) {
    throw unsupported(`the ${String(choice)} tool choice`);
  }
  return choice as ToolMode;
}

// The tools a request offers the model and the choice it makes among them.
export interface ToolUse {
  tools?: ToolDefinition[];
  toolChoice?: ToolChoice;
}

// The functions OpenAI's `allowed_tools` and Gemini's `allowedFunctionNames` let the model call. The model is offered
// only those, since the shared tool choice names one tool at most: one function under `required` becomes that tool,
// and several stay `required` among the tools offered. A name the request does not declare is refused, since the
// model would otherwise be offered fewer tools than the app asked for, and none at all to a required call.
export function allowedToolUse(
  tools: ToolDefinition[] | undefined, mode: ToolMode | undefined, names: string[],
): ToolUse {
  const undeclared = names.filter((name) => !tools?.some((tool) => tool.name === name));
  if (undeclared.length) {
    const listed = undeclared.join(', ');
    throw new WalletRequestError(`The allowed tools name ${listed}, which the request does not declare`, 400);
  }
  const allowed = (tools ?? []).filter((tool) => names.includes(tool.name));
  const toolChoice = mode === 'required' && allowed.length === 1 ? { name: allowed[0].name } : mode;
  return { tools: allowed, toolChoice };
}

// A tool choice that names one function makes the model call it, so the name must be one the request declares, as each
// allowed tool's must: otherwise the model would be told to call a tool it is not offered.
export function declaredToolChoice(
  tools: ToolDefinition[] | undefined, choice: ToolChoice | undefined,
): ToolChoice | undefined {
  if (typeof choice === 'object' && !tools?.some((tool) => tool.name === choice.name)) {
    throw new WalletRequestError(`The tool choice names ${choice.name}, which the request does not declare`, 400);
  }
  return choice;
}

// A file an SDK attached as a `data:` URL: a PDF or a text file, the files the chat format carries. Its URL goes on
// without the media type's parameters, which declared UTF-8 or nothing the chat format reads.
export function filePart(url: string | undefined, name: string | undefined): FilePart {
  const inline = url ? inlineData(url) : null;
  if (!inline) {
    throw unsupported('files given by address or by id');
  }
  if (inline.mediaType !== PDF_TYPE && !isTextFile(inline.mediaType)) {
    throw unsupported(`${inline.mediaType} files`);
  }
  return { type: 'file', url: dataUrl(inline), name: name || 'attachment' };
}

// A tool result as the wallet's chat format holds it: its text, a block to a line, or its text and images as parts
// when it holds an image. A file inside a tool result is refused, since the chat format has no place for it: dropped,
// it would leave the model reading a result without it, or an empty one. Whether the connection takes the images is
// checked once the site is connected (walletFetch.ts).
export function toolResultContent(parts: ContentPart[]): string | ToolResultPart[] {
  if (parts.some((part) => part.type === 'file')) {
    throw unsupported('files inside tool results');
  }
  const resultParts = parts as ToolResultPart[];
  return resultParts.some((part) => part.type === 'image') ? resultParts : toolResultText(resultParts);
}

// A single text stays a string; images, files or several parts stay parts.
export function userContent(parts: ContentPart[]): string | ContentPart[] {
  return parts.length === 1 && parts[0].type === 'text' ? parts[0].text : parts;
}

// Arguments an app's AI SDK sends back that the shared parser refuses make a request the wallet cannot take.
export function requestToolArguments(raw: string | undefined): Record<string, unknown> {
  try {
    return parseToolArguments(raw);
  } catch (error) {
    throw new WalletRequestError((error as Error).message, 400);
  }
}

// The name of the tool a result answers, read from the call earlier in the conversation.
export function toolNameOf(names: Map<string, string>, callId: string): string {
  const name = names.get(callId);
  if (!name) {
    throw new WalletRequestError(`A tool result answers ${callId}, which no earlier tool call made`, 400);
  }
  return name;
}
