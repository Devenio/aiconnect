// The vocabulary a site and the AI Wallet share: one chat format for every provider, the tools a
// site offers, and what a site sees of the wallet. The wallet's connectors translate the chat
// format to each provider's wire protocol and back; `AiConnect.fetch` translates the protocols the
// AI SDKs speak into it.

// A JSON Schema document, which describes the shape of a tool's input or of a JSON answer.
export type JsonSchema = Record<string, unknown>;

// A call the model makes to a tool: its id, the tool's name and the arguments it passes.
export interface ToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

// A piece of text in a message.
export interface TextPart {
  type: 'text';
  text: string;
}

// An image as a `data:` URL, or an https URL for the providers that fetch images themselves.
export interface ImagePart {
  type: 'image';
  url: string;
}

// A file the visitor attached, as a base64 `data:` URL with its name: a PDF, which an account that
// reads PDFs receives whole, or a text file (plain text, Markdown, CSV, JSON), which the model reads
// as text.
export interface FilePart {
  type: 'file';
  url: string;
  name: string;
}

// A piece of a visitor's message: text, an image or a file.
export type ContentPart = TextPart | ImagePart | FilePart;

// A part of a tool's result: its text, and the images it gives a model that reads them.
export type ToolResultPart = TextPart | ImagePart;

// A message of the site that carries its instructions to the model.
export interface SystemMessage {
  role: 'system';
  content: string;
}

// A message the visitor wrote: its text, with any images or files it attached.
export interface UserMessage {
  role: 'user';
  content: string | ContentPart[];
}

// A message the model wrote: its text and the tool calls it asked for.
export interface AssistantMessage {
  role: 'assistant';
  content: string;
  toolCalls?: ToolCall[];
}

// A tool's result. It holds parts only when it carries an image, and text otherwise. Its text parts read a block to a
// line (`toolResultText` in toolResults.ts).
export interface ToolMessage {
  role: 'tool';
  toolCallId: string;
  name: string;
  content: string | ToolResultPart[];
}

// A message of a chat: a system, user, assistant or tool message.
export type ChatMessage = SystemMessage | UserMessage | AssistantMessage | ToolMessage;

// The hints an MCP server gives about what a tool does, such as whether it only reads. They are the server's own
// word, which nothing checks. See modelcontextprotocol.io/specification/2025-06-18/server/tools.
export interface ToolAnnotations {
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
}

// A tool the model may call: its name, what it does, the hints its server gives and its input shape.
export interface ToolDefinition {
  name: string;
  title?: string;
  description: string;
  annotations?: ToolAnnotations;
  inputSchema: JsonSchema;
}

// Whether the model may answer in text, must call a tool, or must call the named one.
export type ToolChoice = 'auto' | 'none' | 'required' | { name: string };

// An answer in JSON, held to the schema when one is given. `strict` asks the providers that offer
// it to refuse any schema they cannot enforce exactly.
export interface ResponseFormat {
  type: 'json';
  schema?: JsonSchema;
  name?: string;
  strict?: boolean;
}

// The settings an account may refuse: its connector leaves them out of the call.
export type GenerationHint = 'maxTokens' | 'temperature' | 'topP' | 'stop';

// What the site asks of the answer. The hints above are left out where the account refuses them;
// a tool choice and a response format always reach the provider. `parallelToolCalls: false` asks the account for one
// tool call at a time, and the provider enforces it: `AiConnect.fetch` passes on every call of the answer it gets.
export interface GenerationOptions {
  maxTokens?: number;
  temperature?: number;
  topP?: number;
  stop?: string[];
  toolChoice?: ToolChoice;
  // False when the answer may call at most one tool, as an app whose tools depend on each other asks.
  parallelToolCalls?: boolean;
  responseFormat?: ResponseFormat;
}

// Who answers a chat: the display name of the account, such as `Claude`, and the model the wallet
// asks it for. A site on Auto learns it here, since the wallet picks the account for each answer.
export interface ChatStart {
  providerName: string;
  model: string;
}

// A request for an answer: the messages so far, the tools the model may call, the options, a signal that stops
// the answer, and the callbacks that receive the start and the text of the answer as it streams.
export interface ChatRequest {
  messages: ChatMessage[];
  tools?: ToolDefinition[];
  options?: GenerationOptions;
  signal?: AbortSignal;
  // On a site, the wallet's session calls it once, before the first text or the result.
  onStart?: (start: ChatStart) => void;
  onText?: (delta: string) => void;
}

// Why the answer ended: it was complete, it reached the token limit, it calls tools, or the
// provider's filter stopped it.
export type FinishReason = 'stop' | 'length' | 'toolCalls' | 'contentFilter';

// The tokens the provider counted for the call. `inputTokens` includes `cachedInputTokens`.
export interface Usage {
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
}

// The answer to a request: the message the model wrote, why it ended, the model that answered and
// its token counts when the provider reports them.
export interface ChatResponse {
  message: AssistantMessage;
  finishReason: FinishReason;
  // The model that answered, as the provider named it.
  model: string;
  // Absent when the provider reports no token counts.
  usage?: Usage;
}

// A chat session, ready to answer: on a site, the wallet answering with the user's account; in the
// wallet, a connector calling the provider with the account's credential.
export interface ProviderSession {
  providerId: string;
  model: string;
  chat(request: ChatRequest): Promise<ChatResponse>;
}

// What the model of an account reads besides text.
export interface ReadableParts {
  image: boolean;
  pdf: boolean;
}

// How the account transcribes the visitor's voice: `live` writes the words while they are spoken,
// `file` transcribes the recording once it ends, and `none` leaves dictation to the browser.
export type DictationMode = 'live' | 'file' | 'none';

// What a site sees of the wallet: whether it may use the visitor's AI, and then which account
// answers it, on which model, what that model reads and how the account transcribes a voice. A
// wallet older than attachments leaves `reads` and `dictation` out. `toolImages` says the wallet takes images
// inside a tool message; a wallet older than them leaves it out and refuses a chat whose tool message holds parts.
export type WalletLink =
  | { connected: false }
  | {
    connected: true;
    providerName: string;
    model?: string;
    reads?: ReadableParts;
    dictation?: DictationMode;
    toolImages?: boolean;
  };

// What a tool call receives besides its arguments. `signal` aborts when the visitor stops the answer: a
// source that passes it to its request cancels the call, and the conversation stops waiting either way. `images`
// says the model reads images in a tool result: a source may then answer with image parts, which reach the model.
// Without it, the conversation gives the model a text stand in for each image a source returns.
export interface ToolCallOptions {
  signal?: AbortSignal;
  images?: boolean;
  // The one time approval token of a call the visitor's second factor confirmed, which the tool's endpoint verifies
  // before it writes (@tensorpass/aiconnect/approval-token). An MCP server receives it in the call's `_meta`, under
  // APPROVAL_TOKEN_META.
  approvalToken?: string;
  // The id of the model's call, which the conversation loop passes on every call. A source that runs the call as a task
  // its server keeps (MCP Tasks) records the task under it, so `resume` finds the task again once the page loaded.
  callId?: string;
  // The id of the conversation the call belongs to, which the loop passes when the conversation has one
  // (`ConversationOptions.conversationId`). A call id is unique within one conversation alone, so a source records a
  // task under both, and the task of one conversation never answers a call of another.
  conversationId?: string;
}

// What resuming a call receives: as for a call, `signal` aborts when the visitor stops the answer, `images` says
// the model reads images in a tool result, and `conversationId` names the conversation of the call.
export type ToolResumeOptions = Pick<ToolCallOptions, 'signal' | 'images' | 'conversationId'>;

// What a reading of the tool catalog receives. `signal` aborts when the visitor stops the answer while the
// catalog loads: a source that passes it to its request cancels the reading, and the conversation stops waiting
// either way.
export interface ToolListOptions {
  signal?: AbortSignal;
}

// A source of tools for a chat: it lists them, calls one by name, and may resume a call that was interrupted.
export interface ToolSource {
  listTools(options?: ToolListOptions): Promise<ToolDefinition[]>;
  callTool(name: string, args: Record<string, unknown>, options?: ToolCallOptions): Promise<string | ToolResultPart[]>;
  // Resumes the call `callId` of the tool `name` that this source started, on this page or an earlier one, and whose
  // result never reached the conversation. It returns null at once, with no request, when the source holds nothing for
  // that call: the loop then gives the call the interrupted result and shows no card. Otherwise it returns the promise
  // of the call's result, which runs no tool: `McpToolSource` waits for the task its server runs the call as. Aborting
  // `signal` with the visitor's Stop, an `AbortError`, cancels that task, and any other reason stops the wait. A source
  // without `resume` leaves such a call to the interrupted result.
  resume?(name: string, callId: string, options?: ToolResumeOptions): Promise<string | ToolResultPart[]> | null;
}
