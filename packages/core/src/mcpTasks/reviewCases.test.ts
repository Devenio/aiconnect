// The cases of the review of the first MCP tasks change, each with the server that showed it: a 2025-11-25 task the
// server forgot, and one bound to a session that ended, read as interrupted; a 2026-07-28 server that acknowledges a
// subscription without the task, that ends each stream right after its acknowledgement, whose clock runs 10 minutes
// behind the visitor's, or that extends a task's time to live; and a call an earlier page left without a result,
// given to a source with no `resume`, which runs nothing and shows no card.

import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { createMcpHandler, McpServer as ModernMcpServer } from '@modelcontextprotocol/server';
import type { ConversationApproval } from '../approval/approvalGate.ts';
import { createApprovalMemory } from '../approval/approvalMemory.ts';
import { McpToolSource } from '../mcpToolSource.ts';
import { runConversation } from '../toolLoop.ts';
import type { ChatMessage, ProviderSession, ToolSource } from '../types.ts';
import { legacyTaskServer, listening, sessionedLegacyTaskServer } from './taskServers.testing.ts';
import { TASKS_EXTENSION } from './taskShapes.ts';

const INTERRUPTED = 'Tool error: This action was interrupted. Its outcome is unknown; check before doing it again.';
const CHAT = { conversationId: 'aiconnect:chat:hook:reports' };
const SUBSCRIPTION_ID = 'io.modelcontextprotocol/subscriptionId';
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const PENDING = Symbol('pending');
const within = <T>(promise: Promise<T>, ms: number) => Promise.race([promise, wait(ms).then(() => PENDING)]);

// The tab's sessionStorage, which the pages of a test share, as the pages of a tab do.
function openTab(t: { after: (cleanup: () => void) => void }): void {
  const values = new Map<string, string>();
  const sessionStorage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key),
  };
  Object.assign(globalThis, { window: { sessionStorage } });
  t.after(() => Reflect.deleteProperty(globalThis, 'window'));
}

// ---------- Finding 1: a 2025-11-25 task the server no longer knows reads as a tool error ----------

test('F1a: resuming a 2025-11-25 task the server forgot reads as interrupted (as on 2026-07-28)', async (t) => {
  openTab(t);
  const server = legacyTaskServer();
  const url = await listening(server.http, t);
  const before = new McpToolSource(url);
  await before.listTools();
  const page = new AbortController();
  t.after(() => page.abort(new Error('The chat left the page')));
  void before.callTool('report', {}, { ...CHAT, callId: 'c1', signal: page.signal }).catch(() => {});
  await server.created;
  await wait(50);
  server.forget();
  const outcome = await new McpToolSource(url).resume('report', 'c1', CHAT);
  assert.equal(outcome, INTERRUPTED, `got: ${String(outcome)}`);
});

test('F1b: a page that loads again on a 2025-11-25 server with sessions reads its task as interrupted', async (t) => {
  openTab(t);
  const server = sessionedLegacyTaskServer();
  const url = await listening(server.http, t);
  const before = new McpToolSource(url);
  await before.listTools();
  const page = new AbortController();
  t.after(() => page.abort(new Error('The chat left the page')));
  void before.callTool('report', {}, { ...CHAT, callId: 'c1', signal: page.signal }).catch(() => {});
  await server.created;
  await wait(50);
  const after = new McpToolSource(url);
  await after.listTools();
  const outcome = await after.resume('report', 'c1', CHAT);
  assert.equal(server.runs(), 1);
  assert.equal(outcome, INTERRUPTED, `got: ${String(outcome)}`);
});

// ---------- A configurable 2026-07-28 tasks server for findings 2 to 4 ----------

interface Knobs {
  // The task ids the acknowledgement names: those asked, or none.
  ackNames: 'asked' | 'none';
  // The server ends the subscription's stream right after its acknowledgement.
  closeAfterAck: boolean;
  // The task's createdAt, as an offset from now in ms (a server clock behind the visitor's is negative).
  createdOffsetMs: number;
  ttlMs: number | null;
  // The interval at which the server wants to be asked for the task, in ms.
  pollIntervalMs?: number;
  // A working state with this ttlMs sent on the subscription right after the acknowledgement.
  extendTtlMs?: number;
}

async function bodyOf(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString();
}

const json = (response: ServerResponse, body: Record<string, unknown>) => {
  response.writeHead(200, { 'content-type': 'application/json' });
  response.end(JSON.stringify(body));
};
const event = (response: ServerResponse, message: Record<string, unknown>) => response.write(
  `event: message\ndata: ${JSON.stringify(message)}\n\n`,
);

// The state of the configurable server: its one task, its open subscription streams and its counts.
interface Served {
  knobs: Knobs;
  counts: { runs: number; gets: number; listens: number; cancels: number };
  task: Record<string, unknown>;
  streams: Set<{ id: unknown; response: ServerResponse }>;
}

// Opens the subscription's stream with its acknowledgement, then ends it or keeps it as the knobs say.
function listen(served: Served, message: { id: unknown; params: { notifications: { taskIds: string[] } } },
  response: ServerResponse): void {
  const { knobs, task, streams } = served;
  served.counts.listens += 1;
  const asked = message.params.notifications.taskIds;
  response.writeHead(200, { 'content-type': 'text/event-stream' });
  event(response, { jsonrpc: '2.0', method: 'notifications/subscriptions/acknowledged', params: {
    _meta: { [SUBSCRIPTION_ID]: message.id }, notifications: { taskIds: knobs.ackNames === 'asked' ? asked : [] },
  } });
  if (knobs.closeAfterAck) {
    response.end();
    return;
  }
  const stream = { id: message.id, response };
  streams.add(stream);
  response.on('close', () => streams.delete(stream));
  if (knobs.extendTtlMs !== undefined && knobs.ackNames === 'asked') {
    task.ttlMs = knobs.extendTtlMs;
    event(response, { jsonrpc: '2.0', method: 'notifications/tasks', params: { ...task,
      _meta: { [SUBSCRIPTION_ID]: message.id } } });
  }
}

// Answers `tools/call` with the task, `tasks/get` with its state and `tasks/cancel`, or returns false.
function answerTask(served: Served, message: { id: unknown; method: string }, response: ServerResponse): boolean {
  const { knobs, task, counts } = served;
  if (message.method === 'tools/call') {
    counts.runs += 1;
    const created = new Date(Date.now() + knobs.createdOffsetMs).toISOString();
    Object.assign(task, { taskId: 'task-1', status: 'working', createdAt: created, lastUpdatedAt: created,
      ttlMs: knobs.ttlMs, pollIntervalMs: knobs.pollIntervalMs });
    json(response, { jsonrpc: '2.0', id: message.id, result: { resultType: 'task', ...task } });
  } else if (message.method === 'tasks/get') {
    counts.gets += 1;
    json(response, { jsonrpc: '2.0', id: message.id, result: { resultType: 'complete', ...task } });
  } else if (message.method === 'tasks/cancel') {
    counts.cancels += 1;
    json(response, { jsonrpc: '2.0', id: message.id, result: { resultType: 'complete' } });
  } else {
    return false;
  }
  return true;
}

function modernServer(knobs: Knobs) {
  const served: Served = { knobs, counts: { runs: 0, gets: 0, listens: 0, cancels: 0 }, task: {}, streams: new Set() };
  const library = toNodeHandler(createMcpHandler(() => {
    const server = new ModernMcpServer({ name: 'reports', version: '1.0.0' },
      { capabilities: { extensions: { [TASKS_EXTENSION]: {} } } });
    server.registerTool('report', { description: 'Build the yearly report' }, () => ({ content: [] }));
    return server;
  }));
  const http = createServer(async (request, response) => {
    const body = await bodyOf(request);
    const message = body ? JSON.parse(body) : undefined;
    if (message && answerTask(served, message, response)) {
      return;
    }
    if (message?.method === 'subscriptions/listen') {
      listen(served, message, response);
    } else if (message && message.id === undefined) {
      response.writeHead(202).end();
    } else {
      const replay = Object.assign(Readable.from([Buffer.from(body)]),
        { method: request.method, url: request.url, headers: request.headers });
      await library(replay as never, response);
    }
  });
  const finish = (text: string) => {
    Object.assign(served.task, { status: 'completed', result: { content: [{ type: 'text', text }] } });
    for (const { id, response } of served.streams) {
      if (knobs.ackNames === 'asked') {
        event(response, { jsonrpc: '2.0', method: 'notifications/tasks', params: { ...served.task,
          _meta: { [SUBSCRIPTION_ID]: id } } });
      }
    }
  };
  return { http, counts: served.counts, finish };
}

const KNOBS: Knobs = { ackNames: 'asked', closeAfterAck: false, createdOffsetMs: 0, ttlMs: null };

test('control: the configurable server follows a task to its result', async (t) => {
  const server = modernServer(KNOBS);
  const source = new McpToolSource(await listening(server.http, t));
  await source.listTools();
  const call = source.callTool('report', {});
  await wait(150);
  server.finish('Ready');
  assert.equal(await within(call, 2000), 'Ready');
  assert.equal(server.counts.gets, 1);
});

// ---------- Finding 2: an acknowledgement that names no task waited for ever ----------

test('F2: a task left out of the acknowledgement is asked for until it ends', async (t) => {
  const server = modernServer({ ...KNOBS, ackNames: 'none', pollIntervalMs: 300 });
  const source = new McpToolSource(await listening(server.http, t));
  await source.listTools();
  const stop = new AbortController();
  t.after(() => stop.abort());
  const call = source.callTool('report', {}, { signal: stop.signal });
  call.catch(() => {});
  await wait(150);
  server.finish('Ready');
  const outcome = await within(call, 2000);
  assert.equal(outcome, 'Ready');
});

// ---------- Finding 3: a stream the server ends after its acknowledgement is reopened in a hot loop ----------

test('F3: a server that ends each subscription after acknowledging it is neither looped nor waited on for ever',
  async (t) => {
    const server = modernServer({ ...KNOBS, closeAfterAck: true });
    const source = new McpToolSource(await listening(server.http, t));
    await source.listTools();
    const stop = new AbortController();
    t.after(() => stop.abort());
    const call = source.callTool('report', {}, { signal: stop.signal });
    call.catch(() => {});
    await wait(500);
    server.finish('Ready');
    const outcome = await within(call, 500);
    const { gets, listens } = server.counts;
    assert.ok(listens <= 3 && outcome !== PENDING,
      `1 s gave ${listens} subscriptions and ${gets} tasks/get, and the call is ${String(outcome)}`);
  });

// ---------- Finding 4: the time to live is read from the visitor's clock, once ----------

test('F4a: a server whose clock is 10 minutes behind, with a 5 minute ttlMs, is followed to the result', async (t) => {
  const server = modernServer({ ...KNOBS, createdOffsetMs: -10 * 60_000, ttlMs: 5 * 60_000 });
  const source = new McpToolSource(await listening(server.http, t));
  await source.listTools();
  const call = source.callTool('report', {});
  await wait(300);
  server.finish('Ready');
  const outcome = await within(call, 2000);
  assert.equal(outcome, 'Ready', `got ${String(outcome)}; tasks/cancel sent ${server.counts.cancels} times`);
});

test('F4b: a ttlMs the server extends while the task works is honoured', async (t) => {
  const server = modernServer({ ...KNOBS, ttlMs: 300, extendTtlMs: 600_000 });
  const source = new McpToolSource(await listening(server.http, t));
  await source.listTools();
  const call = source.callTool('report', {});
  await wait(600);
  server.finish('Ready');
  assert.equal(await within(call, 2000), 'Ready');
});

// ---------- Finding 5: a call an earlier page left without a result, given to a source with no resume ----------

test('F5: a waiting call given to a source with no resume runs nothing and shows no card', async () => {
  const runs: string[] = [];
  const tools: ToolSource = {
    listTools: async () => [{ name: 'place_order', description: 'Places an order', inputSchema: { type: 'object' } }],
    callTool: async (name) => {
      runs.push(name);
      return 'Order placed';
    },
  };
  const cards: unknown[] = [];
  const approval: ConversationApproval = {
    policy: { mode: 'ask' }, memory: createApprovalMemory(),
    ask: async (request) => {
      cards.push(request);
      return 'decline';
    },
  };
  const session: ProviderSession = { providerId: 'p', model: 'm',
    chat: async () => ({ message: { role: 'assistant', content: 'Done.' }, finishReason: 'stop', model: 'm' }) };
  const call = { id: 'c1', name: 'place_order', arguments: { sku: 'A1' } };
  const messages: ChatMessage[] = [{ role: 'user', content: 'Order A1' },
    { role: 'assistant', content: '', toolCalls: [call] }];
  await runConversation({ session, tools, messages, approval });
  assert.deepEqual({ runs, cards: cards.length }, { runs: [], cards: 0 },
    `the tool ran ${runs.length} time(s) and the visitor saw ${cards.length} card(s)`);
});
