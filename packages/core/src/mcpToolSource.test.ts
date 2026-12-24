import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { McpServer as ModernMcpServer, createMcpHandler } from '@modelcontextprotocol/server';
import { APPROVAL_TOKEN_META } from './approvalTokenMeta.ts';
import { createChatGuard } from './guards/chatGuard.ts';
import { McpToolSource } from './mcpToolSource.ts';
import { toolError } from './toolError.ts';
import { runConversation } from './toolLoop.ts';
import type { ChatRequest, ProviderSession } from './types.ts';

// A site's MCP server that fails its first request, as a server still starting does.
function serverFailingOnce() {
  let failed = false;
  return createServer(async (request, response) => {
    if (!failed) {
      failed = true;
      response.writeHead(503).end();
      return;
    }
    const server = new McpServer({ name: 'bookshop', version: '1.0.0' });
    server.registerTool('search', { description: 'Search the catalog' }, async () => ({ content: [] }));
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    await server.connect(transport);
    await transport.handleRequest(request, response);
  });
}

// A server of the 2026-07-28 revision only, as Mastra's `MCPServer` serves its tools: a 2025
// handshake gets the unsupported version error.
function modernOnlyServer() {
  const handler = createMcpHandler(() => {
    const server = new ModernMcpServer({ name: 'bookshop', version: '1.0.0' });
    server.registerTool('search', { description: 'Search the catalog' }, async () => ({
      content: [{ type: 'text', text: '[{"title":"Piranesi"}]' }],
    }));
    return server;
  }, { legacy: 'reject' });
  return createServer(toNodeHandler(handler));
}

// A server whose account tool only a signed in visitor sees, the login being a bearer token.
function serverWithAccountTool() {
  return createServer(async (request, response) => {
    const signedIn = request.headers.authorization === 'Bearer session-token';
    const server = new McpServer({ name: 'bookshop', version: '1.0.0' });
    server.registerTool('search', { description: 'Search the catalog' }, async () => ({ content: [] }));
    if (signedIn) {
      server.registerTool('list_my_orders', { description: 'The visitor\'s orders' }, async () => ({ content: [] }));
    }
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    await server.connect(transport);
    await transport.handleRequest(request, response);
  });
}

// A server of the 2026-07-28 revision that lets a client keep its tool list for a minute in a private entry, and
// lists the account tool to a signed in visitor only.
function cachingServerWithAccountTool() {
  const handler = createMcpHandler(({ requestInfo }) => {
    const server = new ModernMcpServer({ name: 'bookshop', version: '1.0.0' }, {
      cacheHints: { 'tools/list': { ttlMs: 60_000, cacheScope: 'private' } },
    });
    server.registerTool('search', { description: 'Search the catalog' }, async () => ({ content: [] }));
    if (requestInfo?.headers.get('authorization') === 'Bearer session-token') {
      server.registerTool('list_my_orders', { description: 'The visitor\'s orders' }, async () => ({ content: [] }));
    }
    return server;
  });
  return createServer(toNodeHandler(handler));
}

// A server that keeps a session per client, and forgets them all when it restarts, as a redeployed server does.
// A request with a session it does not hold gets 404, as the Streamable HTTP transport says.
function serverWithSessions() {
  const sessions = new Map<string, StreamableHTTPServerTransport>();
  let calls = 0;
  const http = createServer(async (request, response) => {
    const id = request.headers['mcp-session-id'];
    const known = typeof id === 'string' ? sessions.get(id) : undefined;
    if (known) {
      await known.handleRequest(request, response);
      return;
    }
    if (id !== undefined) {
      response.writeHead(404).end();
      return;
    }
    const server = new McpServer({ name: 'bookshop', version: '1.0.0' });
    server.registerTool('search', { description: 'Search the catalog' }, async () => {
      calls += 1;
      return { content: [{ type: 'text', text: `[{"title":"Piranesi"}] ${calls}` }] };
    });
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: randomUUID,
      onsessioninitialized: (sessionId) => {
        sessions.set(sessionId, transport);
      },
    });
    await server.connect(transport);
    await transport.handleRequest(request, response);
  });
  return { http, restart: () => sessions.clear(), sessions };
}

// A server whose tool never answers, as a tool stuck on a slow backend does.
function serverWithHangingTool() {
  return createServer(async (request, response) => {
    const server = new McpServer({ name: 'bookshop', version: '1.0.0' });
    server.registerTool('search', { description: 'Search the catalog' }, () => new Promise<never>(() => {}));
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    await server.connect(transport);
    await transport.handleRequest(request, response);
  });
}

// A server that describes one tool with a title and every annotation hint, one with its title among the annotations,
// one with a title in both places, and one with neither.
function serverWithAnnotatedTool() {
  return createServer(async (request, response) => {
    const server = new McpServer({ name: 'bookshop', version: '1.0.0' });
    server.registerTool('search', {
      title: 'Search the shelves',
      description: 'Search the catalog',
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    }, async () => ({ content: [] }));
    server.registerTool('stock', {
      description: 'Stock of a book', annotations: { title: 'Check the stock', readOnlyHint: true },
    }, async () => ({ content: [] }));
    server.registerTool('reviews', {
      title: 'Read the reviews', description: 'Reviews of a book', annotations: { title: 'Reviews' },
    }, async () => ({ content: [] }));
    server.registerTool('order', { description: 'Order a book' }, async () => ({ content: [] }));
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    await server.connect(transport);
    await transport.handleRequest(request, response);
  });
}

// A server whose tools have a title that is empty or holds only spaces, one of them with a title among its
// annotations.
function serverWithBlankTitles() {
  return createServer(async (request, response) => {
    const server = new McpServer({ name: 'bookshop', version: '1.0.0' });
    server.registerTool('delete_all', {
      title: '', description: 'Delete every order', annotations: { title: 'Delete every order' },
    }, async () => ({ content: [] }));
    server.registerTool('wipe', { title: '   ', description: 'Wipe the shelves' }, async () => ({ content: [] }));
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    await server.connect(transport);
    await transport.handleRequest(request, response);
  });
}

async function listening(http: Server, context: { after: (fn: () => void) => void }): Promise<string> {
  http.listen(0, '127.0.0.1');
  context.after(() => {
    http.closeAllConnections();
    http.close();
  });
  await once(http, 'listening');
  return `http://127.0.0.1:${(http.address() as AddressInfo).port}/mcp`;
}

test('a failed read of the tools lets the next call try again', async (context) => {
  const source = new McpToolSource(await listening(serverFailingOnce(), context));
  await assert.rejects(source.listTools());
  assert.deepEqual((await source.listTools()).map((tool) => tool.name), ['search']);
});

test('the tools of a server that serves only the 2026-07-28 revision are read and called', async (context) => {
  const source = new McpToolSource(await listening(modernOnlyServer(), context));
  assert.deepEqual((await source.listTools()).map((tool) => tool.name), ['search']);
  assert.equal(await source.callTool('search', {}), '[{"title":"Piranesi"}]');
});

test('a source given a fetch sends the site\'s login with each request', async (context) => {
  const url = await listening(serverWithAccountTool(), context);
  const signedIn = new McpToolSource(url, 'bookshop', {
    fetch: (input, init) => {
      const headers = new Headers(init?.headers);
      headers.set('authorization', 'Bearer session-token');
      return fetch(input, { ...init, headers });
    },
  });
  assert.deepEqual((await signedIn.listTools()).map((tool) => tool.name), ['search', 'list_my_orders']);
  assert.deepEqual((await new McpToolSource(url).listTools()).map((tool) => tool.name), ['search']);
});

// A session that answers each question in text and keeps the tools each request offered.
function answeringSession(): ProviderSession & { offered: string[][] } {
  const offered: string[][] = [];
  return {
    providerId: 'test',
    model: 'test',
    offered,
    chat: async (request: ChatRequest) => {
      offered.push((request.tools ?? []).map((tool) => tool.name));
      return { message: { role: 'assistant', content: 'Here.' }, finishReason: 'stop', model: 'test' };
    },
  };
}

test('a server with no cache lifetime is asked at each question, so a visitor who signs in gets their tools',
  async (context) => {
    let signedIn = false;
    let lists = 0;
    const source = new McpToolSource(await listening(serverWithAccountTool(), context), 'bookshop', {
      fetch: (input, init) => {
        lists += String(init?.body).includes('"tools/list"') ? 1 : 0;
        const headers = new Headers(init?.headers);
        if (signedIn) {
          headers.set('authorization', 'Bearer session-token');
        }
        return fetch(input, { ...init, headers });
      },
    });
    const session = answeringSession();
    const ask = () => runConversation({ session, tools: source, messages: [{ role: 'user', content: 'my orders' }] });
    await ask();
    signedIn = true;
    await ask();
    assert.deepEqual(session.offered, [['search'], ['search', 'list_my_orders']]);
    assert.equal(lists, 2);
  });

// A source on the server that keeps its list for a minute, whose fetch signs the visitor in while `signedIn` holds
// and counts the requests for the list.
async function cachingSource(context: { after: (fn: () => void) => void }) {
  const visitor = { signedIn: false, lists: 0 };
  const source = new McpToolSource(await listening(cachingServerWithAccountTool(), context), 'bookshop', {
    fetch: (input, init) => {
      visitor.lists += String(init?.body).includes('"tools/list"') ? 1 : 0;
      const headers = new Headers(init?.headers);
      if (visitor.signedIn) {
        headers.set('authorization', 'Bearer session-token');
      }
      return fetch(input, { ...init, headers });
    },
  });
  const names = async () => (await source.listTools()).map((tool) => tool.name);
  return { source, visitor, names };
}

test('a tool list the server lets the client keep is read once while the login stays the same', async (context) => {
  const { visitor, names } = await cachingSource(context);
  assert.deepEqual(await names(), ['search']);
  assert.deepEqual(await names(), ['search']);
  assert.equal(visitor.lists, 1);
});

test('a kept tool list is read again after the visitor signs in, and again after they sign out', async (context) => {
  const { source, visitor, names } = await cachingSource(context);
  assert.deepEqual(await names(), ['search']);
  visitor.signedIn = true;
  source.authorizationChanged();
  assert.deepEqual(await names(), ['search', 'list_my_orders']);
  assert.deepEqual(await names(), ['search', 'list_my_orders']);
  assert.equal(visitor.lists, 2);
  visitor.signedIn = false;
  source.authorizationChanged();
  assert.deepEqual(await names(), ['search']);
  assert.equal(visitor.lists, 3);
});

test('a reading that fails after the visitor signs in leaves the refresh to the next one', async (context) => {
  const { source, visitor, names } = await cachingSource(context);
  await names();
  visitor.signedIn = true;
  source.authorizationChanged();
  await assert.rejects(source.listTools({ signal: AbortSignal.abort() }));
  assert.deepEqual(await names(), ['search', 'list_my_orders']);
});

test('a call after the server ended the session opens a new one and goes through', async (context) => {
  const { http, restart, sessions } = serverWithSessions();
  const source = new McpToolSource(await listening(http, context));
  assert.deepEqual((await source.listTools()).map((tool) => tool.name), ['search']);
  assert.equal(await source.callTool('search', {}), '[{"title":"Piranesi"}] 1');
  restart();
  assert.equal(await source.callTool('search', {}), '[{"title":"Piranesi"}] 2');
  assert.equal(sessions.size, 1);
  assert.equal(await source.callTool('search', {}), '[{"title":"Piranesi"}] 3');
});

test('the connection of an ended session is closed, so its event stream does not stay open', async (context) => {
  const { http, restart } = serverWithSessions();
  const streams: AbortSignal[] = [];
  const source = new McpToolSource(await listening(http, context), 'bookshop', {
    fetch: (input, init) => {
      if (init?.method === 'GET' && init.signal) {
        streams.push(init.signal);
      }
      return fetch(input, init);
    },
  });
  await source.callTool('search', {});
  restart();
  await source.callTool('search', {});
  assert.equal(streams.length, 2);
  assert.equal(streams[0].aborted, true);
  assert.equal(streams[1].aborted, false);
});

test('calls made at once after the server ended the session share one new session', async (context) => {
  const { http, restart, sessions } = serverWithSessions();
  const source = new McpToolSource(await listening(http, context));
  await source.listTools();
  restart();
  const results = await Promise.all([source.callTool('search', {}), source.callTool('search', {})]);
  assert.deepEqual(results.toSorted(), ['[{"title":"Piranesi"}] 1', '[{"title":"Piranesi"}] 2']);
  assert.equal(sessions.size, 1);
});

test('a 404 from a server that holds no session is not sent again', async (context) => {
  let calls = 0;
  const http = createServer(async (request, response) => {
    const body = await new Response(request as unknown as ReadableStream).text();
    if (body.includes('"tools/call"')) {
      calls += 1;
      response.writeHead(404).end();
      return;
    }
    const server = new McpServer({ name: 'bookshop', version: '1.0.0' });
    server.registerTool('search', { description: 'Search the catalog' }, async () => ({ content: [] }));
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    await server.connect(transport);
    await transport.handleRequest(request, response, body ? JSON.parse(body) : undefined);
  });
  const source = new McpToolSource(await listening(http, context));
  await source.listTools();
  await assert.rejects(source.callTool('search', {}), { status: 404 });
  assert.equal(calls, 1);
});

// Without the signal, the call would wait for the client's timeout of 60 seconds, past this test's own.
test('a call whose signal aborts rejects at once', { timeout: 10_000 }, async (context) => {
  const source = new McpToolSource(await listening(serverWithHangingTool(), context));
  await source.listTools();
  const controller = new AbortController();
  const call = source.callTool('search', {}, { signal: controller.signal });
  setTimeout(() => controller.abort(), 50);
  await assert.rejects(call, /aborted/);
});

// A server that answers its handshake and leaves its first tool list unanswered, as a server still loading its
// catalog does. It calls `hung` once that list request has arrived.
function serverWithHangingCatalog(hung: () => void) {
  let listed = 0;
  return createServer(async (request, response) => {
    const body = await new Response(request as unknown as ReadableStream).text();
    if (body.includes('"tools/list"') && (listed += 1) === 1) {
      hung();
      return;
    }
    const server = new McpServer({ name: 'bookshop', version: '1.0.0' });
    server.registerTool('search', { description: 'Search the catalog' }, async () => ({ content: [] }));
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    await server.connect(transport);
    await transport.handleRequest(request, response, body ? JSON.parse(body) : undefined);
  });
}

// Without the signal, the reading would wait for the client's timeout of 60 seconds, past this test's own.
test('a reading of the catalog whose signal aborts rejects at once, and the next one reads it', {
  timeout: 10_000,
}, async (context) => {
  // The stop comes once the server holds the request. A stop timed by the clock could come during the handshake on
  // a slow machine, so the list request would never leave and the next reading would be the one the server holds.
  const controller = new AbortController();
  const source = new McpToolSource(await listening(serverWithHangingCatalog(() => controller.abort()), context));
  const reading = source.listTools({ signal: controller.signal });
  await assert.rejects(reading, /aborted/);
  assert.deepEqual((await source.listTools()).map((tool) => tool.name), ['search']);
});

// A server whose tools answer with what is not text: an image, a link, a page it embeds, structured data alone,
// and an error that links to its help page.
function serverWithRichResults() {
  return createServer(async (request, response) => {
    const server = new McpServer({ name: 'bookshop', version: '1.0.0' });
    server.registerTool('cover', { description: 'A cover' }, async () => ({
      content: [{ type: 'image', data: 'aGk=', mimeType: 'image/png' }],
    }));
    server.registerTool('manual', { description: 'A manual' }, async () => ({
      content: [{ type: 'resource_link', uri: 'https://shop.example/manual.pdf', name: 'Assembly manual' }],
    }));
    server.registerTool('returns', { description: 'The returns page' }, async () => ({
      content: [{ type: 'resource', resource: { uri: 'https://shop.example/returns', text: 'Within 30 days' } }],
    }));
    server.registerTool('stock', { description: 'Stock' }, async () => ({
      content: [],
      structuredContent: { copies: 3 },
    }));
    server.registerTool('order', { description: 'Order' }, async () => ({
      isError: true,
      content: [{ type: 'resource_link', uri: 'https://shop.example/help', name: 'Help' }],
    }));
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    await server.connect(transport);
    await transport.handleRequest(request, response);
  });
}

test('a result that is not text still tells the model what the tool returned', async (context) => {
  const source = new McpToolSource(await listening(serverWithRichResults(), context));
  assert.equal(await source.callTool('cover', {}),
    '{"content":[{"type":"image","mimeType":"image/png","size":2,"data":"not included"}]}');
  assert.equal(await source.callTool('manual', {}),
    '{"content":[{"type":"resource_link","name":"Assembly manual","uri":"https://shop.example/manual.pdf"}]}');
  assert.equal(await source.callTool('returns', {}),
    '{"content":[{"type":"resource","uri":"https://shop.example/returns","text":"Within 30 days"}]}');
  assert.equal(await source.callTool('stock', {}), '{"copies":3}');
  assert.equal(await source.callTool('order', {}),
    toolError('{"content":[{"type":"resource_link","name":"Help","uri":"https://shop.example/help"}]}'));
});

test('a cover reaches a model that reads images as an image part, and its error stays text', async (context) => {
  const source = new McpToolSource(await listening(serverWithRichResults(), context));
  assert.deepEqual(await source.callTool('cover', {}, { images: true }), [
    { type: 'image', url: 'data:image/png;base64,aGk=' },
  ]);
  assert.equal(await source.callTool('manual', {}, { images: true }),
    '{"content":[{"type":"resource_link","name":"Assembly manual","uri":"https://shop.example/manual.pdf"}]}');
  assert.equal(await source.callTool('order', {}, { images: true }),
    toolError('{"content":[{"type":"resource_link","name":"Help","uri":"https://shop.example/help"}]}'));
});

// The model asks for the manual, then answers with its link: the guard allows the address the resource link gave.
test('an answer may link to the address of a resource link the tool returned', async (context) => {
  const source = new McpToolSource(await listening(serverWithRichResults(), context));
  const answers = [
    { role: 'assistant' as const, content: '', toolCalls: [{ id: 'c1', name: 'manual', arguments: {} }] },
    { role: 'assistant' as const, content: 'Here is [the manual](https://shop.example/manual.pdf).' },
  ];
  const session: ProviderSession = {
    providerId: 'test',
    model: 'test',
    chat: async () => {
      const message = answers.shift()!;
      return { message, finishReason: message.toolCalls ? 'toolCalls' : 'stop', model: 'test' };
    },
  };
  const added = await runConversation({
    session, tools: source, guard: createChatGuard(), messages: [{ role: 'user', content: 'the shelf manual' }],
  });
  assert.equal(added.at(-1)?.content, 'Here is [the manual](https://shop.example/manual.pdf).');
});

test('a listed tool keeps the title and the annotations the server gave it', async (context) => {
  const source = new McpToolSource(await listening(serverWithAnnotatedTool(), context));
  const [search] = await source.listTools();
  assert.equal(search.title, 'Search the shelves');
  assert.deepEqual(search.annotations, {
    readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false,
  });
});

test('a title among the annotations is the tool\'s title when it has none of its own', async (context) => {
  const source = new McpToolSource(await listening(serverWithAnnotatedTool(), context));
  const [, stock, reviews] = await source.listTools();
  assert.equal(stock.title, 'Check the stock');
  assert.deepEqual(stock.annotations, { readOnlyHint: true });
  assert.equal(reviews.title, 'Read the reviews');
  assert.equal('annotations' in reviews, false);
});

test('a title that is empty or holds only spaces gives way to the title among the annotations, or to none',
  async (context) => {
    const source = new McpToolSource(await listening(serverWithBlankTitles(), context));
    const [deleteAll, wipe] = await source.listTools();
    assert.equal(deleteAll.title, 'Delete every order');
    assert.equal('title' in wipe, false);
  });

test('a tool the server gave no title and no annotations has neither key', async (context) => {
  const source = new McpToolSource(await listening(serverWithAnnotatedTool(), context));
  const order = (await source.listTools()).at(-1)!;
  assert.deepEqual(Object.keys(order).toSorted(), ['description', 'inputSchema', 'name']);
});

test('a call the visitor\'s factor confirmed carries its approval token in the call\'s _meta', async (context) => {
  const received: unknown[] = [];
  const http = createServer(async (request, response) => {
    const server = new McpServer({ name: 'bookshop', version: '1.0.0' });
    server.registerTool('refund_order', { description: 'Refund an order' }, async (extra) => {
      received.push(extra._meta?.[APPROVAL_TOKEN_META]);
      return { content: [{ type: 'text', text: 'Refunded' }] };
    });
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    await server.connect(transport);
    await transport.handleRequest(request, response);
  });
  const source = new McpToolSource(await listening(http, context));
  assert.equal(await source.callTool('refund_order', {}, { approvalToken: 'v1.data.signature' }), 'Refunded');
  assert.equal(await source.callTool('refund_order', {}), 'Refunded');
  assert.deepEqual(received, ['v1.data.signature', undefined]);
});

test('a relative address is taken without a page, as on a server render, and fails at the first request', async () => {
  const source = new McpToolSource('/api/mcp');
  await assert.rejects(source.listTools(), /Invalid URL/);
});
