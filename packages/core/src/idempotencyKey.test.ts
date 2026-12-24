// The idempotency key of a `tools/call`. The browser may send one request again when the connection drops before the
// answer, which the fetch below stands in for: it sends each call three times, as Chrome 159 did on 24 December 2026.
// The shop runs an action once for each key, and gives the copies the answer of the first.

import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { APPROVAL_TOKEN_META, IDEMPOTENCY_KEY_META } from './approvalToken.ts';
import { McpToolSource } from './mcpToolSource.ts';
import type { McpFetch } from './mcpToolSource.ts';

// A shop that keeps the answer of each order under its key, and what reached it.
async function openShop(context: TestContext) {
  const received: Record<string, unknown>[] = [];
  const orders = new Map<string, string>();
  const http = createServer(async (request, response) => {
    const server = new McpServer({ name: 'shop', version: '1.0.0' });
    server.registerTool('place_order', { description: 'Place an order' }, async ({ _meta = {} }) => {
      received.push(_meta);
      const key = String(_meta[IDEMPOTENCY_KEY_META]);
      const answer = orders.get(key) ?? `Order ${orders.size + 1} is placed`;
      orders.set(key, answer);
      return { content: [{ type: 'text', text: answer }] };
    });
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    await server.connect(transport);
    await transport.handleRequest(request, response);
  });
  http.listen(0, '127.0.0.1');
  await once(http, 'listening');
  context.after(() => {
    http.closeAllConnections();
    http.close();
  });
  return { url: `http://127.0.0.1:${(http.address() as AddressInfo).port}/mcp`, received, orders };
}

const sentAgain: McpFetch = async (url, init) => {
  if (String(init?.body).includes('"tools/call"')) {
    await (await fetch(url, init)).text();
    await (await fetch(url, init)).text();
  }
  return fetch(url, init);
};

test('an order the browser sends three times is placed once, and a second order has a key of its own', async (t) => {
  const shop = await openShop(t);
  const source = new McpToolSource(shop.url, 'shop', { fetch: sentAgain });
  assert.equal(await source.callTool('place_order', { title: 'Lamp' }), 'Order 1 is placed');
  assert.equal(shop.received.length, 3);
  assert.equal(shop.orders.size, 1);
  assert.equal(await source.callTool('place_order', { title: 'Lamp' }), 'Order 2 is placed');
  assert.equal(shop.received.length, 6);
  assert.equal(shop.orders.size, 2);
  for (const key of shop.orders.keys()) {
    assert.match(key, /^[\w-]{22}$/);
  }
});

test('a call a second factor confirmed carries its key beside its approval token', async (t) => {
  const shop = await openShop(t);
  await new McpToolSource(shop.url).callTool('place_order', {}, { approvalToken: 'v1.data.signature' });
  assert.equal(shop.received[0][APPROVAL_TOKEN_META], 'v1.data.signature');
  assert.equal(shop.orders.size, 1);
  assert.ok(!shop.orders.has('undefined'));
});
