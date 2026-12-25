// The site's MCP server for the chat, at app/api/mcp/route.ts: search the site's pages and read one page,
// from the index scripts/build-index.mjs writes. It holds no state, answers as an event stream, caps each request and
// each result, gives a page longer than one result in parts, checks each result against the chat policy
// before it leaves, and limits each visitor address to 60 requests a minute. The transport counts the bytes
// of a request as it reads them, whatever length the request declares, which needs
// @modelcontextprotocol/sdk 1.31 or later.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import {
  WebStandardStreamableHTTPServerTransport,
} from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { z } from 'zod';
import { checkToolResult } from '@tensorpass/aiconnect';
import { chatPolicy } from '@/lib/ai/chatPolicy.mjs';
import { createRateLimit, tooManyRequests, visitorAddress } from '@/lib/ai/rateLimit.mjs';
import { pagePart, searchIndex } from '@/lib/ai/siteIndex.mjs';
import type { SiteIndex } from '@/lib/ai/siteIndex.mjs';

export const dynamic = 'force-dynamic';

const MAX_BODY_BYTES = 16_384;
// The length of one part of a page's text, in characters. A longer page comes in parts the model asks for
// in turn. A passage needs no cap here: the index holds none longer than its own PASSAGE_CHARS.
const PAGE_CHARS = 6000;
const READ_ONLY = { readOnlyHint: true, openWorldHint: false };
const rateLimit = createRateLimit({ limit: 60, windowMs: 60_000 });
// The index, read once when the route loads. Rebuild it with scripts/build-index.mjs.
const siteIndex: SiteIndex = JSON.parse(readFileSync(path.join(process.cwd(), 'data/site-index.json'), 'utf8'));

const text = (value: string, isError = false) => ({ content: [{ type: 'text' as const, text: value }], isError });

// A result that names something the policy keeps internal never leaves the server: anyone can call it
// without the page.
const checked = (value: string) => (checkToolResult(value, chatPolicy).ok
  ? text(value)
  : text('This result is not available.', true));

function createServer(): McpServer {
  const server = new McpServer({ name: 'site-search', version: '1.0.0' });
  server.registerTool('search_site', {
    title: 'Search the site',
    description: 'Search the pages of this site. Returns up to `limit` passages as JSON, each with its page title, '
      + 'section heading, path and text. Use the words the site would use; if nothing matches, the answer is [] '
      + 'and a shorter query or a synonym is the next try. Cite the path of each page you use.',
    inputSchema: {
      query: z.string().min(2).max(200).describe('Words to look for, such as "return policy" or "delivery Lyon"'),
      limit: z.number().int().min(1).max(8).default(5).describe('How many passages to return'),
    },
    annotations: READ_ONLY,
  }, async ({ query, limit }) => {
    // Each passage leaves whole: the words that ranked it may sit at its end.
    return checked(JSON.stringify(searchIndex(siteIndex, query, limit)));
  });
  server.registerTool('read_page', {
    title: 'Read a page of the site',
    description: 'The full text of one page of this site, by the path search_site returned, such as /returns. '
      + `A text longer than ${PAGE_CHARS} characters comes in parts: the result then gives the length of the whole `
      + 'text and, until the last part, next_start, the start to give to read on.',
    inputSchema: {
      path: z.string().min(1).max(200).describe('The page path, starting with /'),
      start: z.number().int().min(0).default(0)
        .describe('Where to start reading, in characters: the next_start of the previous part. Defaults to 0.'),
    },
    annotations: READ_ONLY,
  }, async ({ path, start }) => {
    const part = pagePart(siteIndex, path, start, PAGE_CHARS);
    if (!part) {
      return text(`No page at ${path}. Use a path from search_site.`, true);
    }
    if (part.text === '' && start > 0) {
      return text(`This text has ${part.length} characters. Give a start below it.`, true);
    }
    return checked(JSON.stringify(part));
  });
  return server;
}

export async function POST(request: Request) {
  const allowed = rateLimit(visitorAddress(request.headers));
  if (!allowed.ok) {
    return tooManyRequests(allowed.retryAfterSeconds);
  }
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    maxRequestBodySize: MAX_BODY_BYTES,
  });
  await createServer().connect(transport);
  return transport.handleRequest(request);
}

function methodNotAllowed() {
  return Response.json({ error: 'Method not allowed' }, { status: 405, headers: { Allow: 'POST' } });
}

export const GET = methodNotAllowed;
export const DELETE = methodNotAllowed;
