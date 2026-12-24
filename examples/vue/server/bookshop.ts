// The bookshop's MCP server: the catalog behind one read only tool. It is stateless over Streamable HTTP, with a new
// server and transport for each POST, so it also runs on a host that keeps nothing between two requests.

import type { IncomingMessage, ServerResponse } from 'node:http';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';

const BOOKS = [
  { title: 'Piranesi', author: 'Susanna Clarke', moods: ['calm', 'dreamy'], pages: 272 },
  { title: 'Gilead', author: 'Marilynne Robinson', moods: ['calm', 'thoughtful'], pages: 247 },
  { title: 'The Hobbit', author: 'J. R. R. Tolkien', moods: ['adventurous', 'cosy'], pages: 310 },
  { title: 'Project Hail Mary', author: 'Andy Weir', moods: ['adventurous', 'funny'], pages: 496 },
];

// The catalog's own words are the only moods the model may send: another one, such as cozy for cosy, finds no book.
const MOODS = [...new Set(BOOKS.flatMap((book) => book.moods))].sort();

function bookServer(): McpServer {
  const server = new McpServer({ name: 'bookshop', version: '0.1.0' });
  server.registerTool('search_books', {
    title: 'Search books',
    description: 'Find books in the catalog by mood. With no mood it lists every book.',
    inputSchema: {
      mood: z.enum(MOODS).optional().describe('The mood the visitor asks for. Leave it out for any mood.'),
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, ({ mood }) => {
    const found = BOOKS.filter((book) => !mood || book.moods.includes(mood));
    return { content: [{ type: 'text', text: JSON.stringify(found) }] };
  });
  return server;
}

export async function handleMcp(request: IncomingMessage, response: ServerResponse): Promise<void> {
  if (request.method !== 'POST') {
    response.writeHead(405, { Allow: 'POST' }).end();
    return;
  }
  const server = bookServer();
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  // Closing the server closes its transport too.
  response.on('close', () => void server.close());
  await server.connect(transport);
  await transport.handleRequest(request, response);
}
