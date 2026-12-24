import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  AI_CATALOG_PATH, cardEntriesOf, discoverMcpServer, SERVER_CARD_TYPE, serverOfCard,
} from './mcpDiscovery.ts';

const SCHEMA = 'https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json';

function card(remotes: unknown[], extra: Record<string, unknown> = {}) {
  return {
    $schema: SCHEMA, name: 'example.com/bookings', version: '1.0.0', description: 'Tables at Chez Example', remotes,
    ...extra,
  };
}

const streamable = (url: string, more: Record<string, unknown> = {}) => ({ type: 'streamable-http', url, ...more });

// A site whose documents are the values of `pages`, by address. Every other address answers 404.
function site(pages: Record<string, unknown>) {
  const asked: string[] = [];
  const fetch = async (url: string | URL, init?: RequestInit) => {
    asked.push(String(url));
    assert.equal(init?.credentials, 'omit');
    const page = pages[String(url)];
    if (page === undefined) {
      return new Response('not found', { status: 404 });
    }
    return new Response(typeof page === 'string' ? page : JSON.stringify(page), { status: 200 });
  };
  return { fetch, asked };
}

test('a card gives its first Streamable HTTP endpoint with its name, title and description', () => {
  const server = serverOfCard(card([
    { type: 'sse', url: 'https://example.com/sse' },
    streamable('https://example.com/mcp'),
  ], { title: 'Bookings' }), 'https://example.com');
  assert.deepEqual(server, {
    endpoint: 'https://example.com/mcp', name: 'example.com/bookings', title: 'Bookings',
    description: 'Tables at Chez Example',
  });
});

test('an endpoint with a variable or a required header is passed over, even when the card gives the value', () => {
  const server = serverOfCard(card([
    streamable('https://{region}.example.com/mcp'),
    streamable('https://example.com/keyed', { headers: [{ name: 'Authorization', isRequired: true, isSecret: true }] }),
    streamable('https://example.com/plan', { headers: [{ name: 'X-Plan', isRequired: true, value: 'free' }] }),
    streamable('https://example.com/open', { headers: [{ name: 'X-Trace', isRequired: false, value: 'on' }] }),
  ]), 'https://example.com');
  assert.equal(server?.endpoint, 'https://example.com/open');
});

test('an http endpoint serves a page on http only', () => {
  const remotes = [streamable('http://localhost:4100/mcp')];
  assert.equal(serverOfCard(card(remotes), 'https://example.com'), null);
  assert.equal(serverOfCard(card(remotes), 'http://localhost:4100')?.endpoint, 'http://localhost:4100/mcp');
});

test('a document without a name, a description or a usable endpoint is no card', () => {
  assert.equal(serverOfCard({ remotes: [streamable('https://example.com/mcp')] }, 'https://example.com'), null);
  assert.equal(serverOfCard(card([]), 'https://example.com'), null);
  assert.equal(serverOfCard(card([{ type: 'streamable-http', url: 'ftp://example.com' }]), 'https://example.com'), null);
  assert.equal(serverOfCard('card', 'https://example.com'), null);
});

test('a catalog gives its MCP entries, linked or embedded, and skips the others', () => {
  const entries = cardEntriesOf({
    specVersion: '1.0',
    entries: [
      { identifier: 'urn:air:example.com:a2a:agent', type: 'application/a2a-agent-card+json', url: '/agent.json' },
      { identifier: 'urn:air:example.com:mcp:bookings', type: SERVER_CARD_TYPE, url: '/mcp/server-card' },
      { identifier: 'urn:air:example.com:mcp:menu', type: SERVER_CARD_TYPE, data: { name: 'menu' } },
    ],
  });
  assert.deepEqual(entries, [{ url: '/mcp/server-card' }, { data: { name: 'menu' } }]);
  assert.deepEqual(cardEntriesOf({ entries: 'none' }), []);
});

test('the page\'s link is read first, and the catalog is not asked when it names a server', async () => {
  const { fetch, asked } = site({ 'https://example.com/cards/bookings.json': card([streamable('https://example.com/mcp')]) });
  const server = await discoverMcpServer({
    origin: 'https://example.com', links: ['https://example.com/cards/bookings.json'], fetch,
  });
  assert.equal(server?.found, 'link');
  assert.equal(server?.cardUrl, 'https://example.com/cards/bookings.json');
  assert.deepEqual(asked, ['https://example.com/cards/bookings.json']);
});

test('without a usable link, the origin\'s catalog leads to the card at its address', async () => {
  const { fetch, asked } = site({
    'https://example.com/broken.json': 'not json',
    [`https://example.com${AI_CATALOG_PATH}`]: {
      specVersion: '1.0',
      entries: [{ identifier: 'urn:air:example.com:mcp:bookings', type: SERVER_CARD_TYPE, url: '/mcp/server-card' }],
    },
    'https://example.com/mcp/server-card': card([streamable('https://example.com/mcp')]),
  });
  const server = await discoverMcpServer({ origin: 'https://example.com', links: ['https://example.com/broken.json'], fetch });
  assert.equal(server?.found, 'catalog');
  assert.equal(server?.endpoint, 'https://example.com/mcp');
  assert.equal(asked.length, 3);
});

test('a card held in the catalog needs no other request', async () => {
  const { fetch, asked } = site({
    [`https://example.com${AI_CATALOG_PATH}`]: {
      entries: [{ type: SERVER_CARD_TYPE, data: card([streamable('https://example.com/mcp')]) }],
    },
  });
  const server = await discoverMcpServer({ origin: 'https://example.com', fetch });
  assert.equal(server?.endpoint, 'https://example.com/mcp');
  assert.equal(server?.cardUrl, undefined);
  assert.equal(asked.length, 1);
});

test('a page that publishes nothing has no server', async () => {
  const { fetch } = site({});
  assert.equal(await discoverMcpServer({ origin: 'https://example.com', fetch }), null);
});

test('a page whose origin is no web address has no catalog, and its link still leads to its card', async () => {
  // A sandboxed frame and a `data:` page report the origin `null`, and a file has no host to hold a catalog.
  for (const origin of ['null', '', 'about:blank', 'file://']) {
    const { fetch, asked } = site({});
    assert.equal(await discoverMcpServer({ origin, fetch }), null, `origin ${JSON.stringify(origin)}`);
    assert.deepEqual(asked, [], `origin ${JSON.stringify(origin)}`);
  }
  const { fetch, asked } = site({ 'https://example.com/card.json': card([streamable('https://example.com/mcp')]) });
  const server = await discoverMcpServer({ origin: 'null', links: ['https://example.com/card.json'], fetch });
  assert.equal(server?.endpoint, 'https://example.com/mcp');
  assert.deepEqual(asked, ['https://example.com/card.json']);
});

test('a failed request is a missing document, and a stopped discovery rejects', async () => {
  const failing = async () => {
    throw new TypeError('Failed to fetch');
  };
  assert.equal(await discoverMcpServer({ origin: 'https://example.com', fetch: failing }), null);
  const controller = new AbortController();
  controller.abort();
  const aborting = async (_url: string | URL, init?: RequestInit) => {
    throw init?.signal?.reason;
  };
  await assert.rejects(discoverMcpServer({ origin: 'https://example.com', fetch: aborting, signal: controller.signal }));
});

test('a required header whose {variable} nobody filled makes the remote unusable', () => {
  const keyed = {
    type: 'streamable-http',
    url: 'https://example.com/keyed',
    headers: [{ name: 'Authorization', isRequired: true, value: 'Bearer {api_key}' }],
  };
  const open = { type: 'streamable-http', url: 'https://example.com/open' };
  const server = serverOfCard({ name: 'example.com/shop', description: 'd', remotes: [keyed, open] }, 'https://example.com');
  assert.equal(server?.endpoint, 'https://example.com/open');
});

// An answer whose body runs to 200 chunks of 64 KB, about 13 MB, with whether its reader cancelled it and how many
// chunks it gave. Without a limit on reading, the whole body is read before the size is checked.
function hugeAnswer() {
  const state = { cancelled: false, chunks: 0 };
  const chunk = new TextEncoder().encode(' '.repeat(64 * 1024));
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      state.chunks += 1;
      controller.enqueue(chunk);
      if (state.chunks === 200) {
        controller.close();
      }
    },
    cancel() {
      state.cancelled = true;
    },
  }, { highWaterMark: 0 });
  return { body, state };
}

test('a card past the limit is dropped as it comes, and the rest of its body is cancelled', async () => {
  const { body, state } = hugeAnswer();
  const fetch = async () => new Response(body, { status: 200 });
  const server = await discoverMcpServer({ origin: 'https://example.com', links: ['https://example.com/card.json'], fetch });
  assert.equal(server, null);
  assert.equal(state.cancelled, true);
  assert.ok(state.chunks <= 5, `read ${state.chunks} chunks of 64 KB for a limit of 256,000 characters`);
});

test('a card whose declared length is over the limit is not read at all', async () => {
  const { body, state } = hugeAnswer();
  const fetch = async () => new Response(body, { status: 200, headers: { 'Content-Length': '50000000' } });
  const server = await discoverMcpServer({ origin: 'https://example.com', links: ['https://example.com/card.json'], fetch });
  assert.equal(server, null);
  assert.equal(state.chunks, 0);
});

test('a card sent in many small chunks reads whole', async () => {
  const text = JSON.stringify(card([streamable('https://example.com/mcp')]));
  const bytes = new TextEncoder().encode(text);
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (let at = 0; at < bytes.length; at += 7) {
        controller.enqueue(bytes.slice(at, at + 7));
      }
      controller.close();
    },
  });
  const fetch = async () => new Response(body, { status: 200 });
  const server = await discoverMcpServer({ origin: 'https://example.com', links: ['https://example.com/card.json'], fetch });
  assert.equal(server?.endpoint, 'https://example.com/mcp');
});
