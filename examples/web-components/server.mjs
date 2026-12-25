// Serves index.html, the bookshop's MCP server at /api/mcp, and its discovery documents (/mcp/server-card and
// /.well-known/ai-catalog.json), the way a real site serves its tools.
// The MCP server answers statelessly over Streamable HTTP, one server and transport per request.
// The transport reads the body so malformed JSON gets a JSON-RPC parse error. A request from another origin goes
// through only when ALLOWED_ORIGIN names it, and gets 403 otherwise (cors.mjs).

import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { BOOK_TOOLS, SEARCH_BOOKS, searchBooks } from './catalog.mjs';
import { prepareMcp } from './cors.mjs';
import { serveDiscovery } from './discovery.mjs';

const PORT = 7107;
// The sites that may call this server from another origin, separated by commas, or *. Empty while the page and the
// server share one origin.
const ALLOWED_ORIGIN = process.env.ALLOWED_ORIGIN ?? '';

function bookServer() {
  const server = new Server({ name: 'bookshop', version: '0.1.0' }, { capabilities: { tools: {} } });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: BOOK_TOOLS }));
  server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    if (params.name !== SEARCH_BOOKS) {
      return { isError: true, content: [{ type: 'text', text: `Unknown tool ${params.name}` }] };
    }
    const found = searchBooks(params.arguments ?? {});
    if ('error' in found) {
      return { isError: true, content: [{ type: 'text', text: found.error }] };
    }
    return { content: [{ type: 'text', text: JSON.stringify(found.books) }] };
  });
  return server;
}

async function handleMcp(request, response) {
  if (prepareMcp(request, response, ALLOWED_ORIGIN)) {
    return;
  }
  const server = bookServer();
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  response.on('close', () => {
    void transport.close();
    void server.close();
  });
  await server.connect(transport);
  await transport.handleRequest(request, response);
}

async function handlePage(response) {
  const page = await readFile(new URL('./index.html', import.meta.url));
  response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(page);
}

createServer((request, response) => {
  const { pathname } = new URL(request.url ?? '/', 'http://localhost');
  if (serveDiscovery(request, response, pathname, PORT)) {
    return;
  }
  const handled = pathname === '/api/mcp' ? handleMcp(request, response) : handlePage(response);
  handled.catch((error) => {
    console.error(error);
    response.writeHead(500).end();
  });
}).listen(PORT, () => console.log(`Bookshop on http://localhost:${PORT}`));
