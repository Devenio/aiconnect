// The site's tools, read from its own MCP server. The same server is the connector users add in
// Claude or ChatGPT, so one tool catalog serves the in page AI mode and the provider apps. The client
// asks the server which protocol revision it serves: a server of the 2026-07-28 revision, such as a
// Mastra `MCPServer`, answers in it, and a server of the 2025 revisions gets the 2025 handshake.
// A request from the page carries the site's cookies, and a site whose login is a token the page sends
// itself, such as `Authorization: Bearer`, passes `fetch`, which adds it to each request. A site whose
// visitor signs in or out without a new page calls `authorizationChanged`, so a tool list the server
// let the client keep is read again for the new login. A server that ended the session the client holds, as a
// restarted server does, gets a new one: the request it refused is sent once more in that session, and
// the old connection is closed once its requests settle, so its event stream does not stay open.
// A tool call may run for as long as the server works on it: each progress notification the server sends restarts
// the client's 60 second limit, with no total limit. A call that hears nothing for 60 seconds is cancelled on the
// server and reads to the model as interrupted with an unknown outcome, since the tool may have acted. A server that
// runs tools as tasks (MCP Tasks, mcpTasks/) answers a call with a task it keeps, and the client waits for the task's
// result: through `subscriptions/listen` on a server of the 2026-07-28 revision (modernTasks.ts), and through
// `tasks/result` on one of 2025-11-25 (legacyTasks.ts). The source records each task under the conversation and the id
// of the model's call (`conversationId` and `callId`, mcpTasks/taskRecord.ts) until it ends, and `resume` waits for the
// task of a call of the same conversation whose result never reached it, as after a page that loaded again, with no
// `tools/call`. The visitor's Stop cancels a task, and a signal aborted for another reason, as a chat that leaves the
// page, stops the waiting and leaves the task to run and in the record. A call whose answer was lost on its way
// (neverAnswered.ts), as when the visitor leaves the page while the server places an order, reads as interrupted too:
// told that the tool failed, the model may place the order again.

import {
  Client, SdkError, SdkErrorCode, SdkHttpError, StreamableHTTPClientTransport,
} from '@modelcontextprotocol/client';
import { DefaultJsonSchemaValidator } from '@modelcontextprotocol/client/_shims';
import { APPROVAL_TOKEN_META } from './approvalTokenMeta.ts';
import { IDEMPOTENCY_KEY_META } from './idempotencyKeyMeta.ts';
import { mcpServerConnected } from './mcpAnnouncement.ts';
import { legacyResult, runsAsTask, startTask } from './mcpTasks/legacyTasks.ts';
import { awaitTask, callOnChannel } from './mcpTasks/modernTasks.ts';
import { OutputCheck } from './mcpTasks/outputCheck.ts';
import { TaskChannel } from './mcpTasks/taskChannel.ts';
import { TaskRecord } from './mcpTasks/taskRecord.ts';
import type { CallAddress } from './mcpTasks/taskRecord.ts';
import { stoppedByVisitor, TASKS_EXTENSION } from './mcpTasks/taskShapes.ts';
import type { CallOutcome, TaskState, ToolCallParams } from './mcpTasks/taskShapes.ts';
import { toolResultContent, toolResultText } from './mcpToolResult.ts';
import { answerLost } from './neverAnswered.ts';
import { INTERRUPTED, toolError } from './toolError.ts';
import type {
  ToolAnnotations, ToolCallOptions, ToolDefinition, ToolListOptions, ToolResultPart, ToolResumeOptions, ToolSource,
} from './types.ts';
import { randomToken } from './webAccounts/pkce.ts';

// The fetch the client sends its requests with, called with the server's address and the request.
export type McpFetch = (url: string | URL, init?: RequestInit) => Promise<Response>;

export interface McpToolSourceOptions {
  fetch?: McpFetch;
  // A site with a site key tells TensorPass the address of this server once the source connected, so the
  // TensorPass connector for Claude and ChatGPT reaches the site's tools there (mcpAnnouncement.ts,
  // siteBeacon.ts). `false` keeps the address from TensorPass, as for a server whose address holds a visitor's
  // token.
  announce?: boolean;
}

// The random bytes of a call's idempotency key, as many as a random UUID holds.
const IDEMPOTENCY_KEY_BYTES = 16;

// The version the client gives of itself.
const CLIENT_VERSION = '0.1.0';

// The status a server of the Streamable HTTP transport answers a request with when it no longer holds its session.
const SESSION_NOT_FOUND = 404;

// A connection to the server, with whether the server gave it a session and the count of its requests
// still running. Once the server ended its session, the connection is closed when that count reaches zero. A server
// of the 2026-07-28 revision that offers tasks gets its tool calls on a task channel of the connection's own.
interface Connection {
  client: Client;
  hasSession: boolean;
  running: number;
  ended: boolean;
  channel?: TaskChannel;
}

// Whether the server refused the request for its session: the connection held one, and the answer was 404.
// The session is read from the connection, since a client already closed by a request made at the same
// time no longer holds its transport.
function sessionEnded(connection: Connection, error: unknown): boolean {
  return error instanceof SdkHttpError && error.status === SESSION_NOT_FOUND && connection.hasSession;
}

// Closing ends the connection's event stream, which a browser on HTTP/1.1 counts among its 6 connections
// to one site. A failure to close a connection the server already forgot leaves nothing for the page to do.
function closeIfDone(connection: Connection): void {
  if (connection.ended && connection.running === 0) {
    connection.client.close().catch(() => {});
    connection.channel?.close().catch(() => {});
  }
}

// Marks the connection whose session the server ended. Requests made at once each see the 404, and the
// first one marks it, so the connection is closed once.
function endConnection(connection: Connection): void {
  if (connection.ended) {
    return;
  }
  connection.ended = true;
  closeIfDone(connection);
}


// The client asks the server for progress only when a call has a callback for it, so a tool call passes this one.
// The SDK shows the progress nowhere, so neither its token nor its message reaches the model or the visitor.
function heardProgress(): void {}

// The options of a tool call. Each progress notification restarts the call's 60 seconds, and no total limit is set
// (`maxTotalTimeout`), as the owner decided for tools that run 30 minutes or more: the visitor's Stop and the 60
// seconds of silence bound a call.
function callOptions(signal: AbortSignal | undefined) {
  return { signal, onprogress: heardProgress, resetTimeoutOnProgress: true };
}

// The result of the `tools/call` request alone, or null when the server sent no result and no progress for 60
// seconds, or when its answer was lost. The client rejects a call the page's signal aborted with the same errors, so a
// stopped answer is told apart by its signal. A handshake that fails before the call is sent stays an error, since the
// tool never ran.
async function unlessSilent<T>(call: Promise<T>, signal?: AbortSignal): Promise<T | null> {
  try {
    return await call;
  } catch (error) {
    const timedOut = error instanceof SdkError && error.code === SdkErrorCode.RequestTimeout;
    if (!signal?.aborted && (timedOut || answerLost(error))) {
      return null;
    }
    throw error;
  }
}

// Whether the server answers tool calls with tasks of the 2026-07-28 revision's extension.
function offersTasks(client: Client): boolean {
  const extensions = client.getServerCapabilities()?.extensions;
  return client.getProtocolEra() === 'modern' && extensions?.[TASKS_EXTENSION] !== undefined;
}

// A task an earlier page started, as known before its first state arrives.
function resumedTask(taskId: string): TaskState {
  return { taskId, status: 'working', ttlMs: null };
}

// The call as the source sends it, with what the conversation passed, and where it records the task the server runs
// the call as.
interface CallPlan {
  name: string;
  params: ToolCallParams;
  signal?: AbortSignal;
  onTask: (taskId: string) => void;
}

// The model reads what a call gave: the tool's result, a task's failure as a tool error, or the interrupted result.
function readOutcome(outcome: CallOutcome, images: boolean): string | ToolResultPart[] {
  if (!outcome) {
    return INTERRUPTED;
  }
  if ('error' in outcome) {
    return toolError(outcome.error);
  }
  const { result } = outcome;
  return result.isError ? toolError(toolResultText(result)) : toolResultContent(result, images);
}

// The hints the server gave the tool, or nothing when it gave none.
function hintsOf(given: ToolAnnotations = {}): ToolAnnotations | undefined {
  const validKeys = ['readOnlyHint', 'destructiveHint', 'idempotentHint', 'openWorldHint'] as const;
  const keys = validKeys.filter((key) => given[key] !== undefined);
  return keys.length > 0 ? Object.fromEntries(keys.map((key) => [key, given[key]])) : undefined;
}

export class McpToolSource implements ToolSource {
  private readonly url: URL | string;
  private readonly clientName: string;
  private readonly fetch: McpFetch | undefined;
  private readonly announces: boolean;
  private connection: Promise<Connection> | null = null;
  // How each tool of the last catalog runs as a task on a server of 2025-11-25: `optional`, `required` or neither.
  private readonly taskSupport = new Map<string, string | undefined>();
  private readonly tasks: TaskRecord;
  // The validator the MCP client checks an ordinary call's result with, which checks a task's result the same way.
  private readonly validator = new DefaultJsonSchemaValidator();
  private readonly output = new OutputCheck(this.validator);
  // The count of the visitor's sign ins and sign outs the site reported, and the one the last list was read in.
  private authorization = 0;
  private listedFor = 0;

  constructor(url: string | URL, clientName = 'aiconnect', options: McpToolSourceOptions = {}) {
    // A server render has no page address. A relative `url` is kept as given there and fails at the first request,
    // so a component that makes its source as it renders does not fail the render.
    const page = globalThis.location?.href;
    this.url = page || URL.canParse(url) ? new URL(url, page) : url;
    this.clientName = clientName;
    this.fetch = options.fetch;
    this.announces = options.announce !== false;
    this.tasks = new TaskRecord(String(this.url));
  }

  // The connection is kept once made. A failed attempt is forgotten, so the next call asks the server again.
  private connected(): Promise<Connection> {
    this.connection ??= this.connect().catch((error: unknown) => {
      this.connection = null;
      throw error;
    });
    return this.connection;
  }

  private get clientInfo() {
    return { name: this.clientName, version: CLIENT_VERSION };
  }

  private async connect(): Promise<Connection> {
    const client = new Client(this.clientInfo,
      { versionNegotiation: { mode: 'auto' }, jsonSchemaValidator: this.validator });
    await client.connect(new StreamableHTTPClientTransport(new URL(this.url), { fetch: this.fetch }));
    if (this.announces) {
      mcpServerConnected(this.url);
    }
    return { client, hasSession: Boolean(client.transport?.sessionId), running: 0, ended: false };
  }

  // Runs a request on the connection. A request the server refused for its session drops that connection, as the
  // transport asks a client to start a new session then, and runs once more on a new one. Requests made at once
  // that get the same 404 share that new connection. A request whose answer a restart cut gets no 404: it fails
  // at the client's timeout of 60 seconds, and the dropped connection is closed once it has.
  private async request<T>(send: (client: Client) => Promise<T>): Promise<T> {
    const current = this.connected();
    const connection = await current;
    try {
      return await this.runOn(connection, send);
    } catch (error) {
      if (!sessionEnded(connection, error)) {
        throw error;
      }
      if (this.connection === current) {
        this.connection = null;
      }
      endConnection(connection);
      return this.runOn(await this.connected(), send);
    }
  }

  private async runOn<T>(connection: Connection, send: (client: Client) => Promise<T>): Promise<T> {
    connection.running += 1;
    try {
      return await send(connection.client);
    } finally {
      connection.running -= 1;
      closeIfDone(connection);
    }
  }

  // Says the visitor signed in or out on the site, so the next reading of the catalog asks the server again. A
  // server of the 2026-07-28 revision may give its list a cache lifetime, and the client then answers from its cache
  // without a request. The site's cookie, or the token its own `fetch` adds, is out of the client's sight, so the
  // client would keep the list of the previous login until that lifetime ends. The MCP specification forbids a
  // private entry to serve another authorization, and only the site knows when its login changed.
  authorizationChanged(): void {
    this.authorization += 1;
  }

  // The catalog is read at each question, on the kept connection. The server lists the tools of the caller's level.
  // A server that sets no cache lifetime is asked each time. One that sets a lifetime is answered from the client's
  // cache while it lasts and the login stays the same; the first reading after `authorizationChanged` asks it again
  // and stores the new list. A reading that fails leaves that refresh to the next one. A stopped answer aborts the
  // request for the list. The connection is shared by every call, so its handshake runs on.
  async listTools({ signal }: ToolListOptions = {}): Promise<ToolDefinition[]> {
    const authorization = this.authorization;
    const cacheMode = authorization === this.listedFor ? 'use' : 'refresh';
    const { tools } = await this.request((client) => client.listTools(undefined, { signal, cacheMode }));
    this.listedFor = authorization;
    this.output.remember(tools);
    this.taskSupport.clear();
    for (const tool of tools) {
      this.taskSupport.set(tool.name, (tool as { execution?: { taskSupport?: string } }).execution?.taskSupport);
    }
    return tools.map((tool) => {
      // MCP 2025-06-18 gave tools a title of their own. Servers of earlier revisions have it among the annotations,
      // so that revision has a client read `annotations.title` before it falls back to the name. A title that is
      // empty or holds only spaces names nothing, so the next one names the tool.
      const title = [tool.title, tool.annotations?.title].find((text) => text?.trim());
      const annotations = hintsOf(tool.annotations);
      return {
        name: tool.name,
        description: tool.description ?? '',
        inputSchema: tool.inputSchema,
        ...(title !== undefined && { title }),
        ...(annotations && { annotations }),
      };
    });
  }

  // The connection's task channel, for a server of the 2026-07-28 revision that offers tasks, made once.
  private channelOf(connection: Connection): TaskChannel {
    connection.channel ??= new TaskChannel({ url: new URL(this.url), fetch: this.fetch, clientInfo: this.clientInfo,
      protocolVersion: connection.client.getNegotiatedProtocolVersion() ?? '' });
    return connection.channel;
  }

  // A call a server of 2025-11-25 runs as a task. Only the request that starts the task runs again on a new session,
  // when the server refused it for its own, and the wait for the result sends no `tools/call`.
  private async asLegacyTask({ params, signal, onTask }: CallPlan): Promise<CallOutcome> {
    const started = await this.request(
      (client) => unlessSilent(startTask(client, params, callOptions(signal)), signal),
    );
    if (!started || !('task' in started)) {
      return started;
    }
    onTask(started.task.taskId);
    return legacyResult((await this.connected()).client, started.task, signal);
  }

  // The call as the server runs it: on the task channel, as a task of 2025-11-25, or as an ordinary call.
  private async outcome(plan: CallPlan): Promise<CallOutcome> {
    const connection = await this.connected();
    if (offersTasks(connection.client)) {
      return this.checked(plan.name, await callOnChannel(this.channelOf(connection), plan));
    }
    if (runsAsTask(connection.client, this.taskSupport.get(plan.name))) {
      return this.checked(plan.name, await this.asLegacyTask(plan));
    }
    const result = await this.request((client) => unlessSilent(client.callTool(plan.params, callOptions(plan.signal)),
      plan.signal));
    return result && { result };
  }

  // Runs `work` for the call at `call`, whose task stays in the record until its outcome is known: a chat that leaves
  // the page stops waiting and leaves the task there for the next page.
  private async tracked(call: CallAddress | null, signal: AbortSignal | undefined,
    work: () => Promise<CallOutcome>): Promise<CallOutcome> {
    try {
      return await work();
    } finally {
      const left = signal?.aborted === true && !stoppedByVisitor(signal);
      if (call && !left) {
        this.tasks.delete(call);
      }
    }
  }

  // A stopped answer aborts the call's request, which rejects at once in place of the client's timeout. A server that
  // sends progress keeps the call open for as long as it works, and one silent for 60 seconds, or whose answer is lost,
  // ends it with the interrupted result, since the tool may have acted all the same. A task the server runs the call as
  // is recorded under `conversationId` and `callId` and awaited until it ends. Every block of the result reaches the
  // model (see mcpToolResult.ts): its images as images when `images` says the model reads them, and as text otherwise.
  // A result marked as an error stays a tool error, in text, and so do a task's failure and its cancellation. A call
  // the visitor's second factor confirmed carries its approval token in `_meta`, for the server to verify before it
  // writes. Every call carries an idempotency key there, drawn once per call. Each copy of the request holds the same
  // one, whether the browser or this source sends it again, so the server can run the action once.
  async callTool(name: string, args: Record<string, unknown>,
    { signal, images = false, approvalToken, callId, conversationId }: ToolCallOptions = {},
  ): Promise<string | ToolResultPart[]> {
    const _meta = {
      [IDEMPOTENCY_KEY_META]: randomToken(IDEMPOTENCY_KEY_BYTES),
      ...(approvalToken && { [APPROVAL_TOKEN_META]: approvalToken }),
    };
    const params: ToolCallParams = { name, arguments: args, _meta };
    // A call of no conversation gets no record, since another conversation without one may share this source and
    // the call's id.
    const call = callId !== undefined && conversationId !== undefined ? { callId, conversationId } : null;
    const onTask = (taskId: string) => call && this.tasks.set(call, taskId);
    const outcome = await this.tracked(call, signal, () => this.outcome({ name, params, signal, onTask }));
    return readOutcome(outcome, images);
  }

  // The outcome of a call that did not come through `Client.callTool`, its result checked against the tool's output
  // schema as that method checks an ordinary call's (mcpTasks/outputCheck.ts).
  private checked(name: string, outcome: CallOutcome): CallOutcome {
    if (outcome && 'result' in outcome) {
      this.output.check(name, outcome.result);
    }
    return outcome;
  }

  // Waits for the task `taskId` of the call at `call` of the tool `name`, and gives its result as a call would.
  private async resumeHeld(name: string, call: CallAddress, taskId: string,
    { signal, images = false }: ToolResumeOptions): Promise<string | ToolResultPart[]> {
    const connection = await this.connected();
    const { client } = connection;
    const task = resumedTask(taskId);
    const outcome = await this.tracked(call, signal, async () => {
      if (offersTasks(client)) {
        return this.checked(name, await awaitTask(this.channelOf(connection), task, signal));
      }
      const legacy = client.getServerCapabilities()?.tasks !== undefined;
      return legacy ? this.checked(name, await legacyResult(client, task, signal)) : null;
    });
    return readOutcome(outcome, images);
  }

  // Gives null at once, before any request, when the source recorded no task for the call `callId` of the conversation
  // `options.conversationId`, as for a call that ran as an ordinary call, a call of another conversation or a call of
  // no conversation, which the source records nothing for; the loop then gives the call the interrupted result with
  // no card. Otherwise it waits for that task, recorded on this page or an earlier one, with no `tools/call`, and gives
  // its result checked against the output schema of the tool `name`. A task the server no longer knows, and a server
  // that no longer runs tools as tasks, give the interrupted result. Aborting `signal` with the visitor's Stop cancels
  // the task, and any other reason stops the wait.
  resume(name: string, callId: string, options: ToolResumeOptions = {}): Promise<string | ToolResultPart[]> | null {
    const { conversationId } = options;
    if (conversationId === undefined) {
      return null;
    }
    const call = { callId, conversationId };
    const taskId = this.tasks.get(call);
    return taskId === null ? null : this.resumeHeld(name, call, taskId, options);
  }
}
