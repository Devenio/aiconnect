// A `tools/call` that reached the site's server and whose answer never came back (mcpToolSource.ts): the connection cut
// before the answer or inside it, and a gateway that answers a 5xx status in the server's place. The tool may have
// acted, so the model reads the call as interrupted with an unknown outcome, as it reads a silent call: a failed tool
// is one it may call again. A call the server answered, with an error of its own or a refusal, and a call that
// was never sent, since the handshake before it failed, stay tool errors. The shop's servers answer in JSON over real
// HTTP, of each revision, with tasks and without, and count the orders they placed.

import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { McpToolSource } from './mcpToolSource.ts';
import { TASKS_EXTENSION } from './mcpTasks/taskShapes.ts';
import { runConversation } from './toolLoop.ts';
import type { ChatMessage, ProviderSession } from './types.ts';

// The words of #508 for a call whose answer never came.
const INTERRUPTED = 'Tool error: This action was interrupted. Its outcome is unknown; check before doing it again.';

const MODERN = '2026-07-28';
const LEGACY = '2025-11-25';

interface JsonRpcRequest {
  id?: number | string;
  method: string;
}

// What a test does with the answer of an order the shop placed: `answer` is the JSON-RPC response it would send.
type Loss = (response: ServerResponse, answer: string) => void;

interface Shop {
  revision: typeof MODERN | typeof LEGACY;
  // Whether the server offers to run its tool as a task, which the client asks for in a request of another kind.
  tasks?: boolean;
  lose: Loss;
}

// How a server of each revision says it runs tools as tasks.
const TASKS = {
  [MODERN]: { extensions: { [TASKS_EXTENSION]: {} } },
  [LEGACY]: { tasks: { requests: { tools: { call: {} } } } },
};

async function requestOf(request: IncomingMessage): Promise<JsonRpcRequest> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    chunks.push(chunk as Buffer);
  }
  return JSON.parse(Buffer.concat(chunks).toString()) as JsonRpcRequest;
}

const answerJson = (response: ServerResponse, text: string, status = 200) => {
  response.writeHead(status, { 'content-type': 'application/json' }).end(text);
};

// The shop's MCP server, whose tool `place_order` places its order before the answer meets `lose`.
function shopServer({ revision, tasks = false, lose }: Shop): { http: Server; placed: () => number } {
  const capabilities = { tools: {}, ...(tasks && TASKS[revision]) };
  const serverInfo = { name: 'shop', version: '1.0.0' };
  const complete = revision === MODERN ? { resultType: 'complete' } : {};
  const cached = revision === MODERN ? { ttlMs: 0, cacheScope: 'private' } : {};
  const execution = tasks && revision === LEGACY ? { execution: { taskSupport: 'optional' } } : {};
  const orderTool = { name: 'place_order', inputSchema: { type: 'object' }, ...execution };
  const results: Record<string, object | undefined> = {
    'server/discover': revision === MODERN
      ? { ...complete, ...cached, supportedVersions: [MODERN], capabilities, serverInfo } : undefined,
    initialize: { protocolVersion: LEGACY, capabilities, serverInfo },
    'tools/list': { ...complete, ...cached, tools: [orderTool] },
  };
  let placed = 0;
  const http = createServer(async (request, response) => {
    if (request.method !== 'POST') {
      response.writeHead(405).end();
      return;
    }
    const { id, method } = await requestOf(request);
    if (id === undefined) {
      response.writeHead(202).end();
    } else if (method === 'tools/call') {
      placed += 1;
      const content = [{ type: 'text', text: `Order ${placed} is placed` }];
      lose(response, JSON.stringify({ jsonrpc: '2.0', id, result: { ...complete, content } }));
    } else {
      const error = { code: -32_601, message: 'Method not found' };
      answerJson(response, JSON.stringify({ jsonrpc: '2.0', id, ...(results[method] ? { result: results[method] }
        : { error }) }));
    }
  });
  return { http, placed: () => placed };
}

type Context = { after: (fn: () => void) => void };

async function listening(http: Server, context: Context): Promise<string> {
  http.listen(0, '127.0.0.1');
  context.after(() => {
    http.closeAllConnections();
    http.close();
  });
  await once(http, 'listening');
  return `http://127.0.0.1:${(http.address() as AddressInfo).port}/mcp`;
}

const LOSSES: [string, Loss][] = [
  ['the connection is cut before the answer', (response) => response.destroy()],
  ['the connection is cut inside the answer', (response, answer) => {
    response.writeHead(200, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(answer) });
    response.write(answer.slice(0, 20), () => response.destroy());
  }],
  ['the answer is cut and the connection closes as if whole', (response, answer) => {
    response.writeHead(200, { 'content-type': 'application/json', connection: 'close' }).end(answer.slice(0, 20));
  }],
  ['the gateway answers 502', (response) => answerJson(response, '{"message":"Bad gateway"}', 502)],
  ['the gateway answers 504', (response) => answerJson(response, '{"message":"Gateway timeout"}', 504)],
  ['a 500 says nothing', (response) => answerJson(response, '{"jsonrpc":"2.0","id":null,"error":{}}', 500)],
];

const SERVERS: [string, Omit<Shop, 'lose'>][] = [
  [`a ${LEGACY} server`, { revision: LEGACY }],
  [`a ${LEGACY} server with tasks`, { revision: LEGACY, tasks: true }],
  [`a ${MODERN} server`, { revision: MODERN }],
  [`a ${MODERN} server with tasks`, { revision: MODERN, tasks: true }],
];

for (const [name, server] of SERVERS) {
  for (const [loss, lose] of LOSSES) {
    test(`an order ${name} placed reads as interrupted when ${loss}`, async (context) => {
      const shop = shopServer({ ...server, lose });
      const source = new McpToolSource(await listening(shop.http, context));
      await source.listTools();
      assert.equal(await source.callTool('place_order', {}), INTERRUPTED);
      assert.equal(shop.placed(), 1, 'the call is not sent again');
    });
  }
}

// A model that orders once more when a tool failed, and that asks the visitor first when the outcome is unknown.
function orderingSession(): ProviderSession {
  let orders = 0;
  const order = (): ChatMessage & { role: 'assistant' } => {
    orders += 1;
    return { role: 'assistant', content: '', toolCalls: [{ id: `o${orders}`, name: 'place_order', arguments: {} }] };
  };
  const say = (content: string): ChatMessage & { role: 'assistant' } => ({ role: 'assistant', content });
  return {
    providerId: 'test',
    model: 'test',
    chat: async ({ messages }) => {
      const last = messages.at(-1)!;
      const read = String(last.content);
      const failed = last.role === 'tool' && read.startsWith('Tool error:') && read !== INTERRUPTED;
      const message = last.role === 'user' || failed ? order()
        : say(read === INTERRUPTED ? 'Shall I check your order?' : 'Your order is placed.');
      return { message, finishReason: message.toolCalls ? 'toolCalls' : 'stop', model: 'test' };
    },
  };
}

test('a gateway that times out once while an order runs leaves one order, not two', async (context) => {
  let answers = 0;
  const shop = shopServer({ revision: LEGACY, lose: (response, answer) => {
    answers += 1;
    answerJson(response, answers === 1 ? '' : answer, answers === 1 ? 504 : 200);
  } });
  const tools = new McpToolSource(await listening(shop.http, context));
  const messages: ChatMessage[] = [{ role: 'user', content: 'Order one Piranesi' }];
  const added = await runConversation({ session: orderingSession(), tools, messages });
  assert.equal(shop.placed(), 1);
  assert.equal(added.at(-1)?.content, 'Shall I check your order?');
});

// A JSON-RPC error is the server's answer, whatever its status. The MCP SDK's server gives the ones it sends with an
// error status a null id.
const REFUSALS = [{ status: 200 }, { status: 500 }, { status: 503, id: null }];

for (const [name, server] of SERVERS) {
  for (const { status, ...own } of REFUSALS) {
    test(`an order ${name} refuses with a JSON-RPC error and status ${status} reads in its words`, async (context) => {
      const shop = shopServer({ ...server, lose: (response, answer) => {
        const { id } = JSON.parse(answer) as { id: number };
        const error = { code: -32_603, message: 'Out of stock' };
        answerJson(response, JSON.stringify({ jsonrpc: '2.0', id, ...own, error }), status);
      } });
      const source = new McpToolSource(await listening(shop.http, context));
      await source.listTools();
      await assert.rejects(source.callTool('place_order', {}), /Out of stock/);
    });
  }
}

test('a call the server refuses with a 4xx status stays a tool error', async (context) => {
  const shop = shopServer({ revision: LEGACY, lose: (response) => answerJson(response, 'Too many requests', 429) });
  const source = new McpToolSource(await listening(shop.http, context));
  await assert.rejects(source.callTool('place_order', {}), /Too many requests/);
});

test('a call never sent, since the server was down for the handshake, stays an error', async (context) => {
  const shop = shopServer({ revision: LEGACY, lose: (response, answer) => answerJson(response, answer) });
  const url = await listening(shop.http, context);
  shop.http.close();
  await once(shop.http, 'close');
  await assert.rejects(new McpToolSource(url).callTool('place_order', {}), (error: Error) => (
    !error.message.includes('interrupted')));
  assert.equal(shop.placed(), 0);
});

test('a call the visitor stops while its connection is lost still rejects with the stop', async (context) => {
  const stop = new AbortController();
  const shop = shopServer({ revision: LEGACY, lose: (response) => {
    stop.abort();
    response.destroy();
  } });
  const source = new McpToolSource(await listening(shop.http, context));
  await source.listTools();
  await assert.rejects(source.callTool('place_order', {}, { signal: stop.signal }));
});
