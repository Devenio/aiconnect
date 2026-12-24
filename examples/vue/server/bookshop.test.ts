// The bookshop's MCP server over real HTTP, read with the tool source the page uses: the one tool it offers, a search
// with and without a mood, a mood the catalog does not know, and a method the server does not take.

import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import { McpToolSource } from '@tensorpass/aiconnect';
import { handleMcp } from './bookshop.ts';

const server = createServer((request, response) => void handleMcp(request, response));
let url = '';

before(async () => {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/mcp`;
});

after(() => {
  server.close();
  server.closeAllConnections();
});

async function titles(args: Record<string, unknown>): Promise<string[]> {
  const found = JSON.parse(await new McpToolSource(url).callTool('search_books', args) as string);
  return found.map((book: { title: string }) => book.title);
}

test('the model is offered one read only search, with the moods of the catalog', async () => {
  const tools = await new McpToolSource(url).listTools();
  assert.deepEqual(tools.map((tool) => tool.name), ['search_books']);
  assert.equal(tools[0].annotations?.readOnlyHint, true);
  const { mood } = tools[0].inputSchema.properties as { mood: { enum: string[] } };
  assert.deepEqual(mood.enum, ['adventurous', 'calm', 'cosy', 'dreamy', 'funny', 'thoughtful']);
});

test('a search finds the books of the mood, and every book without one', async () => {
  assert.deepEqual(await titles({ mood: 'calm' }), ['Piranesi', 'Gilead']);
  assert.equal((await titles({})).length, 4);
});

test('a mood the catalog does not know reads as a tool error that names the moods it takes', async () => {
  const result = await new McpToolSource(url).callTool('search_books', { mood: 'cozy' });
  assert.match(result as string, /^Tool error: [^]*"cosy"/);
});

test('the server takes POST alone', async () => {
  const response = await fetch(url);
  assert.equal(response.status, 405);
  assert.equal(response.headers.get('allow'), 'POST');
});
