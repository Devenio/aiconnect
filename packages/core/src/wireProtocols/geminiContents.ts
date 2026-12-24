// The Gemini `generateContent` protocol, as Google's Gen AI SDK and the Vercel AI SDK's `google()`
// models speak it. The path says whether to stream (`:streamGenerateContent`). Streamed answers go
// as plain data events of the same response shape; the last one carries the tool calls, the
// finish reason and the token counts. Gemini may leave tool call ids out: calls then get one in
// order, and each result answers the first open call of its name. Several function responses of one content that
// carry the same call id are one result. A function response carries its images in its `parts`, and one with an
// `error` reads as a failed tool's result. A failure once the stream began is one more data event holding the error
// in Google's shape.
// HONOURED lists the top level fields the reader takes into the request, and IGNORED the fields it leaves out: those
// that change neither the shape nor the content of the answer, and `safetySettings`, which tunes Google's filters with
// a setting the wallet's chat format has no place for. The settings inside `generationConfig` have their own two
// lists, GENERATION_HONOURED with checks of their values, and GENERATION_IGNORED for `seed`, `topK`, the penalties and
// `thinkingConfig`, which the model answers without. Any other field, at the top level or inside `generationConfig`,
// gets a 400 that names it, a field Google adds later too, until someone adds it to one of the lists.

import { instructionsText, textOf } from '../chatContent.ts';
import type {
  ChatMessage, ChatResponse, ContentPart, FinishReason, JsonSchema, ToolCall, ToolDefinition, ToolMessage,
  ToolResultPart, Usage,
} from '../types.ts';
import { toolError } from '../toolError.ts';
import { WalletRequestError } from '../walletProvider.ts';
import type { EventWriter } from './eventStream.ts';
import type { WalletAnswer } from './walletAnswer.ts';
import {
  allowedToolUse, EMPTY_PARAMETERS, filePart, invalidField, LOGPROBS, objectList, optionalNumber, optionalText,
  refuseUnlistedFields, toolResultContent, unsupported, userContent,
} from './wireProtocol.ts';
import type { AnswerContext, RequestFields, ToolMode, ToolUse, WireProtocol, WireRequest } from './wireProtocol.ts';

interface WirePart {
  text?: string;
  thought?: boolean;
  inlineData?: { mimeType: string; data: string; displayName?: string };
  fileData?: { mimeType?: string; fileUri: string };
  functionCall?: { id?: string; name: string; args?: Record<string, unknown> };
  functionResponse?: { id?: string; name: string; response?: Record<string, unknown>; parts?: unknown[] };
}

interface WireContent {
  role?: string;
  parts?: WirePart[];
}

interface FunctionDeclaration {
  name: string;
  description?: string;
  parameters?: JsonSchema;
  parametersJsonSchema?: JsonSchema;
}

interface WireTool {
  functionDeclarations?: FunctionDeclaration[];
}

interface GenerateBody {
  contents?: WireContent[];
  systemInstruction?: string | WireContent;
  tools?: WireTool | WireTool[];
  toolConfig?: { functionCallingConfig?: { mode?: string; allowedFunctionNames?: string[] } };
  generationConfig?: {
    maxOutputTokens?: number;
    temperature?: number;
    topP?: number;
    responseLogprobs?: boolean;
    stopSequences?: string[];
    candidateCount?: number;
    responseMimeType?: string;
    responseSchema?: JsonSchema;
    responseJsonSchema?: JsonSchema;
    responseModalities?: string[];
  };
}

// The conversation being read, with the tool calls still waiting for their result.
interface Reading {
  messages: ChatMessage[];
  open: ToolCall[];
  calls: number;
  // Every call id the app gave, which a call without one never takes.
  given: Set<string | undefined>;
}

const FINISH_REASONS: Record<FinishReason, string> = {
  stop: 'STOP',
  toolCalls: 'STOP',
  length: 'MAX_TOKENS',
  contentFilter: 'SAFETY',
};

const TEXT_MODALITIES = new Set(['TEXT', 'MODALITY_UNSPECIFIED']);

// The fields of the generateContent reference (https://ai.google.dev/api/generate-content) the reader takes. The model
// is named by the path.
const HONOURED = new Set(['contents', 'systemInstruction', 'tools', 'toolConfig', 'generationConfig']);

// The first ones label the request, pick its service tier or say whether Google logs it. `safetySettings` sets how
// strictly Google's filters block an answer: the account's own filters apply.
const IGNORED = new Set(['labels', 'serviceTier', 'store', 'safetySettings']);

const FIELDS: RequestFields = { honoured: HONOURED, ignored: IGNORED };

// The settings of `generationConfig` the reader takes, the answer's type and count with checks of their values.
const GENERATION_HONOURED = new Set([
  'maxOutputTokens', 'temperature', 'topP', 'stopSequences', 'responseLogprobs', 'candidateCount', 'responseMimeType',
  'responseSchema', 'responseJsonSchema', 'responseModalities',
]);

// `seed`, `topK`, the penalties and `thinkingConfig` tune the sampling and the thinking of the model, which answers on
// its account's defaults and on the thinking effort the visitor set in the wallet. `mediaResolution` sets how many
// tokens an image costs, `enableEnhancedCivicAnswers` asks Google's models for fuller answers on elections, and the
// routing settings pick the model on Google's side, as the path's model does.
const GENERATION_IGNORED = new Set([
  'seed', 'topK', 'presencePenalty', 'frequencyPenalty', 'thinkingConfig', 'mediaResolution',
  'enableEnhancedCivicAnswers', 'routingConfig', 'modelSelectionConfig',
]);

const GENERATION_FIELDS: RequestFields = { honoured: GENERATION_HONOURED, ignored: GENERATION_IGNORED };

const TOOL_MODES: Record<string, ToolMode> = { AUTO: 'auto', NONE: 'none', ANY: 'required', VALIDATED: 'auto' };

const GOOGLE_STATUSES: Record<number, string> = {
  400: 'INVALID_ARGUMENT',
  401: 'UNAUTHENTICATED',
  403: 'PERMISSION_DENIED',
  404: 'NOT_FOUND',
  429: 'RESOURCE_EXHAUSTED',
  503: 'UNAVAILABLE',
};

// The bounds Gemini's schema holds as int64, which its JSON, and so the types of Google's Gen AI SDK, write as
// strings, such as `minItems: '1'`. JSON Schema takes them as integers only.
const INT64_BOUNDS = ['minItems', 'maxItems', 'minLength', 'maxLength', 'minProperties', 'maxProperties'];

// Gemini's schema writes every enum value as a string, such as `{ type: INTEGER, enum: ['101', '201'] }`.
function numberValue(value: unknown): unknown {
  return typeof value === 'string' && value.trim() && Number.isFinite(Number(value)) ? Number(value) : value;
}

// Gemini's OpenAPI style schema as JSON Schema: lower case types, `nullable` as a null type, int64 bounds and the
// values of a number enum as numbers, and no `propertyOrdering`, which other providers refuse. A nullable enum lists
// null among its values too, since JSON Schema checks `enum` apart from `type` and would refuse the null the type
// allows.
function jsonSchemaOf(schema: JsonSchema): JsonSchema {
  const converted: JsonSchema = { ...schema };
  delete converted.propertyOrdering;
  delete converted.nullable;
  for (const key of INT64_BOUNDS) {
    if (typeof schema[key] === 'string' && /^\d+$/.test(schema[key])) {
      converted[key] = Number(schema[key]);
    }
  }
  if (typeof schema.type === 'string') {
    const type = schema.type.toLowerCase();
    converted.type = schema.nullable ? [type, 'null'] : type;
    if (Array.isArray(schema.enum) && (type === 'integer' || type === 'number')) {
      converted.enum = schema.enum.map(numberValue);
    }
  }
  if (schema.nullable && Array.isArray(converted.enum) && !converted.enum.includes(null)) {
    converted.enum = [...converted.enum, null];
  }
  if (schema.properties) {
    const properties = Object.entries(schema.properties as Record<string, JsonSchema | null>);
    converted.properties = Object.fromEntries(properties.map(([name, value]) => [name, jsonSchemaOf(value ?? {})]));
  }
  if (schema.items) {
    converted.items = Array.isArray(schema.items)
      ? schema.items.map((item) => jsonSchemaOf(item as JsonSchema))
      : jsonSchemaOf(schema.items as JsonSchema);
  }
  if (Array.isArray(schema.anyOf)) {
    converted.anyOf = (schema.anyOf as JsonSchema[]).map(jsonSchemaOf);
  }
  return converted;
}

const isAbsent = (value: unknown): value is null | undefined => value === undefined || value === null;

function isObject(value: unknown): value is JsonSchema {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// The schema the app wrote at `field`, once every place `jsonSchemaOf` reads a schema holds an object: the schema
// itself, each of its properties, its items and each entry of its anyOf. Anything else is the app's mistake, answered
// with a 400 that names where it is. Converted, a string would spread into its characters, and a number, a boolean or a
// list would become `{}`, a schema that takes any value. A property that is null passes, since Google's API takes it,
// and is converted as a schema with no constraint.
function checkedSchema(schema: unknown, field: string): JsonSchema {
  if (!isObject(schema)) {
    throw invalidField(field, 'an object');
  }
  const { properties, items, anyOf } = schema;
  if (!isAbsent(properties)) {
    if (!isObject(properties)) {
      throw invalidField(`${field}.properties`, 'an object');
    }
    for (const [name, property] of Object.entries(properties)) {
      if (property !== null) {
        checkedSchema(property, `${field}.properties.${name}`);
      }
    }
  }
  if (Array.isArray(items)) {
    items.forEach((item, index) => checkedSchema(item, `${field}.items.${index}`));
  } else if (!isAbsent(items)) {
    checkedSchema(items, `${field}.items`);
  }
  if (Array.isArray(anyOf)) {
    anyOf.forEach((entry, index) => checkedSchema(entry, `${field}.anyOf.${index}`));
  }
  return schema;
}

// The schema at `field` checked and converted, or undefined when the app left it out or sent null.
function schemaAt(schema: unknown, field: string): JsonSchema | undefined {
  return isAbsent(schema) ? undefined : jsonSchemaOf(checkedSchema(schema, field));
}

// An image, or a PDF or a text file given inline. A file Gemini fetches by its address is an image.
function mediaPart(mimeType: string | undefined, url: string, name?: string): ContentPart {
  if (mimeType?.startsWith('image/')) {
    return { type: 'image', url };
  }
  if (url.startsWith('data:')) {
    return filePart(url, name);
  }
  throw unsupported(`${mimeType ?? 'untyped'} files`);
}

// The data or the address of a file part, which Google lists as required. A number, a list or an object there is
// refused with the 400 that names the field: `startsWith` or `replace` on it threw a TypeError, a 500 the SDKs try
// again. The type and the name, which a part may leave out, go through optionalText.
function partText(value: unknown, field: string): string {
  if (typeof value !== 'string') {
    throw invalidField(field, 'a text');
  }
  return value;
}

function partOf(part: WirePart): ContentPart {
  if (typeof part.text === 'string') {
    return { type: 'text', text: part.text };
  }
  if (part.inlineData) {
    const mimeType = optionalText(part.inlineData.mimeType, 'inlineData.mimeType');
    const data = partText(part.inlineData.data, 'inlineData.data');
    const displayName = optionalText(part.inlineData.displayName, 'inlineData.displayName');
    return mediaPart(mimeType, `data:${mimeType};base64,${data}`, displayName);
  }
  if (part.fileData) {
    const mimeType = optionalText(part.fileData.mimeType, 'fileData.mimeType');
    return mediaPart(mimeType, partText(part.fileData.fileUri, 'fileData.fileUri'));
  }
  throw unsupported(`the ${Object.keys(part).join(', ')} part`);
}

// The id of a call the app sent without one: its place among the conversation's calls, or the next number whose id no
// other call was given. A call that shared an id with another took the other's result.
function newCallId(reading: Reading): string {
  while (reading.given.has(`call_${reading.calls}`)) {
    reading.calls += 1;
  }
  return `call_${reading.calls}`;
}

function readModel(reading: Reading, parts: WirePart[]): void {
  const toolCalls: ToolCall[] = parts.filter((part) => part.functionCall).map((part) => {
    const { id, name, args } = part.functionCall!;
    reading.calls += 1;
    return { id: id ?? newCallId(reading), name, arguments: args ?? {} };
  });
  reading.open.push(...toolCalls);
  const content = textOf(parts.filter((part) => !part.functionCall).map(partOf));
  reading.messages.push({ role: 'assistant', content, ...(toolCalls.length ? { toolCalls } : {}) });
}

type FunctionResponse = NonNullable<WirePart['functionResponse']>;

// A function response as a tool result: its response as JSON, then the images of its `parts`, which hold media
// only (`FunctionResponsePart` in @google/genai). A file there is refused. A response with an `error`, which Gemini
// reads as the call's failure and the Vercel AI SDK's google() models send for a tool that threw, leads with the
// tool error's prefix, as the Anthropic protocol reads `is_error`.
function functionResult(response: FunctionResponse): string | ToolResultPart[] {
  const json = JSON.stringify(response.response ?? {});
  const text = response.response?.error ? toolError(json) : json;
  const media = objectList(response.parts, 'parts').map((part) => partOf(part as WirePart));
  return media.length ? toolResultContent([{ type: 'text', text }, ...media]) : text;
}

// Several pieces of one result, read as one, each piece on a line of its own as a result's text blocks are
// (toolResults.ts), or as parts once a piece holds an image.
function joinedResult(first: ToolMessage['content'], next: ToolMessage['content']): ToolMessage['content'] {
  if (typeof first === 'string' && typeof next === 'string') {
    return `${first}\n${next}`;
  }
  const parts = (content: ToolMessage['content']): ToolResultPart[] => (
    typeof content === 'string' ? [{ type: 'text', text: content }] : content);
  return [...parts(first), ...parts(next)];
}

// Takes a response into the conversation: the result of the first open call it answers, or else one more piece of a
// result this same content gave for the same call id. The AI SDK's google() models send each text part of a tool's
// result as a function response of its own for a Gemini 2 model, all with the call's id. A piece without an id joins
// nothing: with two parallel calls of one name, joining by name gave the first call one piece and the second call
// the rest. A response that answers no open call and no result of its content is refused.
function takeResponse(reading: Reading, results: ToolMessage[], response: FunctionResponse): void {
  const content = functionResult(response);
  const index = reading.open.findIndex((call) => (response.id ? call.id === response.id : call.name === response.name));
  if (index >= 0) {
    const [call] = reading.open.splice(index, 1);
    const result: ToolMessage = { role: 'tool', toolCallId: call.id, name: call.name, content };
    results.push(result);
    reading.messages.push(result);
    return;
  }
  const earlier = response.id ? results.findLast((result) => result.toolCallId === response.id) : undefined;
  if (!earlier) {
    throw new WalletRequestError(`A function response answers ${response.name}, which no open call made`, 400);
  }
  earlier.content = joinedResult(earlier.content, content);
}

function readUser(reading: Reading, parts: WirePart[]): void {
  const results: ToolMessage[] = [];
  for (const part of parts.filter((candidate) => candidate.functionResponse)) {
    takeResponse(reading, results, part.functionResponse!);
  }
  const rest = parts.filter((part) => !part.functionResponse).map(partOf);
  if (rest.length) {
    reading.messages.push({ role: 'user', content: userContent(rest) });
  }
}

// Consecutive model contents are one answer: a chat of Google's Gen AI SDK keeps a streamed answer in its history as
// one content per chunk, so their parts are read as one assistant message rather than one message per piece of text.
// Each content's parts are validated once and appended, so a long stream stays linear in the number of chunks. The
// contents are copied, so the app's body stays as it sent it.
function turns(contents: WireContent[]): WireContent[] {
  const merged: (WireContent & { parts: WirePart[] })[] = [];
  for (const content of contents) {
    const parts = objectList(content.parts, 'parts');
    const last = merged.at(-1);
    if (last?.role === 'model' && content.role === 'model') {
      // One push per part: push(...parts) passes every part as an argument, and 200,000 parts overflow the stack.
      for (const part of parts) {
        last.parts.push(part);
      }
    } else {
      merged.push({ ...content, parts: [...parts] });
    }
  }
  return merged;
}

// Thought parts hold the provider's own reasoning, which another account cannot read.
function readMessages(body: GenerateBody): ChatMessage[] {
  const contents = turns(objectList(body.contents, 'contents'));
  const given = new Set(contents.flatMap(({ parts }) => (parts ?? []).map((part) => part.functionCall?.id)));
  const reading: Reading = { messages: [], open: [], calls: 0, given };
  const system = typeof body.systemInstruction === 'string'
    ? body.systemInstruction
    : instructionsText(objectList(body.systemInstruction?.parts, 'parts').map(partOf));
  if (system) {
    reading.messages.push({ role: 'system', content: system });
  }
  for (const content of contents) {
    const parts = objectList(content.parts, 'parts').filter((part) => !part.thought);
    if (content.role === 'model') {
      readModel(reading, parts);
    } else {
      readUser(reading, parts);
    }
  }
  return reading.messages;
}

function readTools(tools: GenerateBody['tools']): ToolDefinition[] | undefined {
  if (!tools) {
    return undefined;
  }
  return objectList([tools].flat(), 'tools').flatMap((tool) => {
    if (!tool.functionDeclarations) {
      throw unsupported(`the ${Object.keys(tool).join(', ')} tool`);
    }
    const declarations = objectList(tool.functionDeclarations, 'functionDeclarations');
    return declarations.map(({ name, description, parameters, parametersJsonSchema }) => ({
      name,
      description: description ?? '',
      inputSchema: parametersJsonSchema ?? schemaAt(parameters, 'tools.functionDeclarations.parameters')
        ?? EMPTY_PARAMETERS,
    }));
  });
}

// The calling mode Gemini names, the default for none or MODE_UNSPECIFIED. A mode Gemini does not know is refused, as
// Gemini refuses it, where it read as no choice and the model chose freely.
function callingMode(mode: string | undefined): ToolMode | undefined {
  if (!mode || mode === 'MODE_UNSPECIFIED') {
    return undefined;
  }
  if (!Object.hasOwn(TOOL_MODES, mode)) {
    throw unsupported(`the ${mode} function calling mode`);
  }
  return TOOL_MODES[mode];
}

// `allowedFunctionNames` names the functions the model may call, in the calling mode.
function readToolUse(body: GenerateBody): ToolUse {
  const tools = readTools(body.tools);
  const calling = body.toolConfig?.functionCallingConfig;
  const mode = callingMode(optionalText(calling?.mode, 'toolConfig.functionCallingConfig.mode'));
  const names = calling?.allowedFunctionNames ?? [];
  return names.length ? allowedToolUse(tools, mode, names) : { tools, toolChoice: mode };
}

// The types of answer the wallet asks every account for: text, and JSON with or without a schema. Gemini also
// answers with one value of an enum (text/x.enum), which no other protocol asks for. Without its schema the model
// would answer in free text and the app could not tell, so it is refused; the same enum in a JSON schema is taken.
const ANSWER_TYPES = new Set(['text/plain', 'application/json']);

// The texts of a list the request holds, none when the field is missing or null. Any other value is the app's
// mistake: a string has no find, so it would throw a TypeError, a 500 the SDKs try again, instead of the 400 that
// names the field.
function textList(value: unknown, field: string): string[] {
  if (value === undefined || value === null) {
    return [];
  }
  if (!Array.isArray(value) || !value.every((item) => typeof item === 'string')) {
    throw invalidField(field, 'a list of texts');
  }
  return value;
}

// The single check of a request's fields: the generation settings the wallet cannot honour, each refused with a 400
// where the answer would come back without what it asks, then the fields no list holds. The checks of a value come
// first, since their message says what to ask instead.
function refuseUntakenConfig(raw: Record<string, unknown>): void {
  const generation = (raw as GenerateBody).generationConfig ?? {};
  if (generation.responseLogprobs) {
    throw unsupported(LOGPROBS);
  }
  if ((optionalNumber(generation.candidateCount, 'generationConfig.candidateCount') ?? 1) > 1) {
    throw unsupported('several candidates per request');
  }
  // The wallet answers in text: an image or audio answer would come back as text, without its data.
  const media = textList(generation.responseModalities, 'generationConfig.responseModalities')
    .find((modality) => !TEXT_MODALITIES.has(modality));
  if (media) {
    throw unsupported(`answers in ${media.toLowerCase()}; ask for TEXT only`);
  }
  const mimeType = optionalText(generation.responseMimeType, 'generationConfig.responseMimeType');
  if (mimeType && !ANSWER_TYPES.has(mimeType)) {
    throw unsupported(`answers of type ${mimeType}; ask for application/json with a schema instead`);
  }
  refuseUnlistedFields(raw, FIELDS);
  refuseUnlistedFields(generation as Record<string, unknown>, GENERATION_FIELDS, 'generationConfig');
}

function read(raw: Record<string, unknown>, url: URL): WireRequest {
  refuseUntakenConfig(raw);
  const body = raw as GenerateBody;
  const generation = body.generationConfig ?? {};
  const { responseJsonSchema, responseSchema } = generation;
  const schema = responseJsonSchema ?? schemaAt(responseSchema, 'generationConfig.responseSchema');
  const json = generation.responseMimeType === 'application/json';
  const { tools, toolChoice } = readToolUse(body);
  return {
    request: {
      messages: readMessages(body),
      tools,
      options: {
        maxTokens: generation.maxOutputTokens,
        temperature: generation.temperature,
        topP: generation.topP,
        stop: generation.stopSequences,
        toolChoice,
        responseFormat: json ? { type: 'json', schema } : undefined,
      },
    },
    stream: /:streamGenerateContent$/i.test(url.pathname),
  };
}

function usageMetadata(usage: Usage | undefined) {
  if (!usage) {
    return undefined;
  }
  return {
    promptTokenCount: usage.inputTokens,
    candidatesTokenCount: usage.outputTokens,
    totalTokenCount: usage.inputTokens + usage.outputTokens,
    cachedContentTokenCount: usage.cachedInputTokens,
  };
}

function callParts(calls: ToolCall[] = []): WirePart[] {
  return calls.map((call) => ({ functionCall: { id: call.id, name: call.name, args: call.arguments } }));
}

function chunk(context: AnswerContext, model: string, parts: WirePart[], response?: ChatResponse) {
  const finish = response ? { finishReason: FINISH_REASONS[response.finishReason] } : {};
  return {
    candidates: [{ content: { role: 'model', parts }, index: 0, ...finish }],
    usageMetadata: usageMetadata(response?.usage),
    modelVersion: model,
    responseId: context.id,
  };
}

// The last event never has empty parts: Google's Gen AI SDK takes a chunk with no part for an invalid answer, and a
// chat of that SDK then keeps an empty turn in its history in place of the whole answer streamed before it.
async function stream(answer: WalletAnswer, write: EventWriter, context: AnswerContext): Promise<void> {
  const { model } = await answer.started;
  for await (const text of answer.texts()) {
    write.send(chunk(context, model, [{ text }]));
  }
  const response = await answer.result;
  const calls = callParts(response.message.toolCalls);
  write.send(chunk(context, response.model, calls.length ? calls : [{ text: '' }], response));
}

function body(response: ChatResponse, context: AnswerContext) {
  const { content, toolCalls } = response.message;
  const parts = [...(content ? [{ text: content }] : []), ...callParts(toolCalls)];
  return chunk(context, response.model, parts, response);
}

function errorBody(error: WalletRequestError) {
  return { error: { code: error.status, message: error.message, status: GOOGLE_STATUSES[error.status] ?? 'INTERNAL' } };
}

// A failure once the stream began is one more event of it, in the error's own shape, which Google's Gen AI SDK
// raises as the error of its status. Without it the stream broke, and the SDK had neither status nor message.
export const geminiContents: WireProtocol = {
  read, stream, body, error: errorBody,
  streamError: (error) => ({ data: errorBody(error) }),
};
