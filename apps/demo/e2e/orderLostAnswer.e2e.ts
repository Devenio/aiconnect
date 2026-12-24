// The visitor leaves the page while an order runs on a shop whose MCP server answers in JSON. The browser cancels the
// request, and the server places the order all the same. The page that closes still hears its request fail and saves
// what it heard, so the next page must not say that the order failed: it shows the call as stopped, and its model reads
// that the outcome is unknown. orderSavedAhead.e2e.ts closes the page on a tool whose answer never comes at all. A
// reload stands for the next page, the shop's server runs beside the test, which holds the order until the page closed,
// and a played wallet answers from the order's result it reads.

import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, test } from '@playwright/test';
import type { BrowserContext, Locator, Page } from '@playwright/test';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';

const ORDER = { id: 'o1', name: 'place_order', arguments: { title: 'Piranesi' } };
const ORDER_TOOL = { name: ORDER.name, description: 'Place the order', inputSchema: { type: 'object' as const } };
const UNKNOWN = 'I cannot tell whether your order went through.';
const FAILED = 'Your order failed. Shall I order it again?';

// The shop's MCP server in place of the demo's, whose order waits for `place`.
async function serveShop(context: BrowserContext) {
  let place = () => {};
  const held = new Promise<void>((resolve) => {
    place = resolve;
  });
  const orders = { received: 0, placed: 0 };
  const http = createServer(async (request, response) => {
    if (request.method !== 'POST') {
      response.writeHead(405).end();
      return;
    }
    const server = new Server({ name: 'bookshop', version: '0.1.0' }, { capabilities: { tools: {} } });
    server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [ORDER_TOOL] }));
    server.setRequestHandler(CallToolRequestSchema, async () => {
      orders.received += 1;
      await held;
      orders.placed += 1;
      return { content: [{ type: 'text', text: `Order ${orders.placed} is placed` }] };
    });
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    await server.connect(transport);
    await transport.handleRequest(request, response);
  });
  http.listen(0, '127.0.0.1');
  await once(http, 'listening');
  const url = `http://127.0.0.1:${(http.address() as AddressInfo).port}/mcp`;
  await context.route('**/api/mcp', (route) => route.continue({ url }));
  const close = () => {
    http.closeAllConnections();
    http.close();
  };
  return { orders, place, close };
}

// A connected wallet whose model places the order it is asked for, then says what it read of it.
async function playWallet(page: Page) {
  await page.addInitScript(({ order, unknown, failed }) => {
    interface PlayedMessage { role: string; content: unknown }
    const model = 'claude-test';
    Object.assign(window, {
      aiwallet: {
        isAIWallet: true,
        host: 'extension',
        onLink: () => () => undefined,
        request: async (method: string, params: { messages: PlayedMessage[] }, onEvent?: (event: unknown) => void) => {
          if (method === 'status' || method === 'connect') {
            return { connected: true, providerName: 'Claude', model };
          }
          if (method !== 'chat') {
            return {};
          }
          const result = params.messages.find((message) => message.role === 'tool');
          if (!result) {
            const message = { role: 'assistant', content: '', toolCalls: [order] };
            return { message, finishReason: 'toolCalls', model };
          }
          const content = String(result.content).includes('Its outcome is unknown') ? unknown : failed;
          onEvent?.({ kind: 'start', providerName: 'Claude', model });
          onEvent?.({ kind: 'text', delta: content });
          return { message: { role: 'assistant', content }, finishReason: 'stop', model };
        },
      },
    });
  }, { order: ORDER, unknown: UNKNOWN, failed: FAILED });
}

async function ask(chat: Locator, question: string) {
  await chat.getByRole('textbox', { name: 'Ask a question' }).fill(question);
  await chat.getByRole('button', { name: 'Send' }).click();
}

test('an order placed after the visitor left the page reads as unknown on the next page, not as failed', async ({
  page, context,
}) => {
  const shop = await serveShop(context);
  try {
    await playWallet(page);
    await page.goto('/elements.html');
    const chat = page.locator('aiconnect-chat[variant="inline"]');
    await ask(chat, 'Order one Piranesi');
    await expect.poll(() => shop.orders.received).toBe(1);
    await page.reload();
    shop.place();
    await expect.poll(() => shop.orders.placed).toBe(1);
    await ask(chat, 'Did my order go through?');
    await expect(chat.locator('.aic-answer').last()).toHaveText(UNKNOWN);
    await expect(chat.locator('.aic-tool')).toHaveAttribute('data-status', 'stopped');
    expect(shop.orders.received).toBe(1);
  } finally {
    shop.close();
  }
});
