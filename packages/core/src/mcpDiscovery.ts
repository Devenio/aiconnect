// How a client finds the MCP server a site publishes, before it connects, as the TensorPass app does on a page
// its browser opens. A site says where its server is in one of two ways, read in this order:
//
// 1. A `<link rel="mcp" href="...">` in the page, whose address is the server's Server Card. The page already
//    holds it, so it costs no request until the card is read.
// 2. The AI Catalog at `/.well-known/ai-catalog.json` of the page's origin, the domain wide discovery of MCP
//    Server Cards (SEP-2127, Final, https://modelcontextprotocol.io/seps/2127-mcp-server-cards). Its entries of
//    type `application/mcp-server-card+json` link a card with `url` or hold it in `data`.
//
// A card (https://github.com/modelcontextprotocol/experimental-ext-server-card) names the server and lists its
// remote endpoints. The first endpoint of type `streamable-http` the client can open without asking anyone for
// anything is used: a full address with no `{variable}` to fill and no header the card requires. An endpoint
// on https serves every page, and one on http serves a page that is itself on http, as a site in development
// is. A card's fields are the site's own word, read only to offer the server and to reach it: the tools and
// what they do come from the server itself once connected.

import { parsedAddress } from './address.ts';
import type { McpFetch } from './mcpToolSource.ts';

// The `rel` of the page's `<link>` element that names the site's MCP server.
export const MCP_LINK_REL = 'mcp';
// The path of an origin's AI Catalog.
export const AI_CATALOG_PATH = '/.well-known/ai-catalog.json';
// The media type of a Server Card.
export const SERVER_CARD_TYPE = 'application/mcp-server-card+json';
// The media type of an AI Catalog.
export const AI_CATALOG_TYPE = 'application/ai-catalog+json';

// The most characters a card or a catalog may hold. A larger document is not read: its body is read as it comes
// and dropped once it passes the limit, so a large or endless answer costs no more than the limit.
const MAX_DOCUMENT_CHARACTERS = 256_000;

// The most bytes a document of that many characters can take in UTF-8, where a character takes up to 4.
const MAX_DOCUMENT_BYTES = MAX_DOCUMENT_CHARACTERS * 4;

// The most cards one catalog has read, so a catalog with many entries costs a bounded number of requests.
const MAX_CATALOG_CARDS = 8;

// The schemes a card or a catalog is read over.
const WEB_SCHEMES = ['https:', 'http:'];

// An MCP server a site publishes, as its card describes it.
export interface DiscoveredMcpServer {
  // The address of its Streamable HTTP endpoint.
  endpoint: string;
  // The card's `name`, such as `example.com/bookings`.
  name: string;
  title?: string;
  description: string;
  // The address the card was read from, when it had one of its own.
  cardUrl?: string;
  // How the page named it: its `<link rel="mcp">`, or its origin's AI Catalog.
  found: 'link' | 'catalog';
}

// What discovery reads: the page's origin, its `<link rel="mcp">` addresses, a fetch and a stop signal.
export interface McpDiscoveryOptions {
  // The origin of the page, such as `https://example.com`.
  origin: string;
  // The addresses of the page's `<link rel="mcp">` elements, resolved against the page.
  links?: readonly string[];
  // The fetch the documents are read with. The page's own fetch when none is given.
  fetch?: McpFetch;
  signal?: AbortSignal;
}

// An entry of an AI Catalog that describes an MCP server: its card at an address, or the card itself.
export type CatalogCardEntry = { url: string } | { data: unknown };

type ServerOfCard = Omit<DiscoveredMcpServer, 'found' | 'cardUrl'>;

const isRecord = (value: unknown): value is Record<string, unknown> => (
  typeof value === 'object' && value !== null && !Array.isArray(value)
);

const isText = (value: unknown): value is string => typeof value === 'string' && value.trim() !== '';

// Whether the card requires a remote's header. The client opens an endpoint by its address alone and sends no
// header from the card, so an endpoint with a required header is passed over, whatever value the card gives it.
function requiresHeader(header: unknown): boolean {
  return isRecord(header) && header.isRequired === true;
}

// The address of a remote the client opens as it is: Streamable HTTP, a full address on a scheme the page may
// reach, with nothing to fill in.
function usableEndpoint(remote: unknown, pageScheme: string): string | null {
  if (!isRecord(remote) || remote.type !== 'streamable-http' || !isText(remote.url) || remote.url.includes('{')) {
    return null;
  }
  const headers = Array.isArray(remote.headers) ? remote.headers : [];
  if (headers.some(requiresHeader)) {
    return null;
  }
  const url = parsedAddress(remote.url);
  const schemes = pageScheme === 'http:' ? ['https:', 'http:'] : ['https:'];
  return url && schemes.includes(url.protocol) ? url.href : null;
}

/**
 * The server a Server Card describes, with the first endpoint a page on `pageOrigin` can open, or null when the
 * document is no card or names no such endpoint.
 */
export function serverOfCard(card: unknown, pageOrigin: string): ServerOfCard | null {
  if (!isRecord(card) || !isText(card.name) || !isText(card.description) || !Array.isArray(card.remotes)) {
    return null;
  }
  const pageScheme = parsedAddress(pageOrigin)?.protocol ?? 'https:';
  const endpoint = card.remotes.map((remote) => usableEndpoint(remote, pageScheme)).find(Boolean);
  if (!endpoint) {
    return null;
  }
  const title = isText(card.title) ? card.title.trim() : undefined;
  return { endpoint, name: card.name.trim(), description: card.description.trim(), ...(title ? { title } : {}) };
}

/** The entries of an AI Catalog that describe an MCP server, in the catalog's order. */
export function cardEntriesOf(catalog: unknown): CatalogCardEntry[] {
  if (!isRecord(catalog) || !Array.isArray(catalog.entries)) {
    return [];
  }
  return catalog.entries.flatMap((entry): CatalogCardEntry[] => {
    if (!isRecord(entry) || entry.type !== SERVER_CARD_TYPE) {
      return [];
    }
    if (isText(entry.url)) {
      return [{ url: entry.url }];
    }
    return 'data' in entry ? [{ data: entry.data }] : [];
  });
}

// The text of an answer, or null when it holds more than MAX_DOCUMENT_CHARACTERS. An answer whose declared length
// is already too large is not read at all, and one that grows past the limit is cancelled there. An answer with no
// body has an empty text.
async function textWithin(response: Response): Promise<string | null> {
  if (Number(response.headers.get('content-length')) > MAX_DOCUMENT_BYTES) {
    await response.body?.cancel().catch(() => {});
    return null;
  }
  if (!response.body) {
    return '';
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      text += decoder.decode();
      return text.length > MAX_DOCUMENT_CHARACTERS ? null : text;
    }
    text += decoder.decode(value, { stream: true });
    if (text.length > MAX_DOCUMENT_CHARACTERS) {
      await reader.cancel().catch(() => {});
      return null;
    }
  }
}

// The JSON document at `url`, or null when it cannot be read: a failed request, a status other than 200, a
// document too large or not JSON. A stopped discovery rejects.
async function readDocument(url: string, accept: string, { fetch, signal }: McpDiscoveryOptions): Promise<unknown> {
  const send = fetch ?? globalThis.fetch.bind(globalThis);
  let text: string;
  try {
    const response = await send(url, { headers: { Accept: accept }, signal, credentials: 'omit' });
    if (response.status !== 200) {
      return null;
    }
    const body = await textWithin(response);
    if (body === null) {
      return null;
    }
    text = body;
  } catch (error) {
    if (signal?.aborted) {
      throw error;
    }
    return null;
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

// The server of the card at `url`, an address the page or its catalog gave, resolved against `base`.
async function serverAt(
  url: string, base: string, found: DiscoveredMcpServer['found'], options: McpDiscoveryOptions,
): Promise<DiscoveredMcpServer | null> {
  // A full address stands without a base, which the origin `null` of a sandboxed frame cannot be.
  const address = parsedAddress(url, base) ?? parsedAddress(url);
  if (!address || !WEB_SCHEMES.includes(address.protocol)) {
    return null;
  }
  const server = serverOfCard(await readDocument(address.href, SERVER_CARD_TYPE, options), options.origin);
  return server ? { ...server, cardUrl: address.href, found } : null;
}

async function fromCatalog(options: McpDiscoveryOptions): Promise<DiscoveredMcpServer | null> {
  // An origin that is no web address has no catalog to ask: a sandboxed frame and a `data:` page report the
  // origin `null`, which names no host, and a file has none either.
  const catalogAddress = parsedAddress(AI_CATALOG_PATH, options.origin);
  if (!catalogAddress || !WEB_SCHEMES.includes(catalogAddress.protocol)) {
    return null;
  }
  const catalogUrl = catalogAddress.href;
  const catalog = await readDocument(catalogUrl, `${AI_CATALOG_TYPE}, application/json`, options);
  for (const entry of cardEntriesOf(catalog).slice(0, MAX_CATALOG_CARDS)) {
    const server = 'url' in entry
      ? await serverAt(entry.url, catalogUrl, 'catalog', options)
      : serverOfCard(entry.data, options.origin);
    if (server) {
      return { found: 'catalog', ...server };
    }
  }
  return null;
}

/**
 * The MCP server the page at `origin` publishes: the first usable card its `<link rel="mcp">` elements name,
 * else the first one its origin's AI Catalog lists. Null when the page publishes none.
 */
export async function discoverMcpServer(options: McpDiscoveryOptions): Promise<DiscoveredMcpServer | null> {
  for (const link of options.links ?? []) {
    const server = await serverAt(link, options.origin, 'link', options);
    if (server) {
      return server;
    }
  }
  return fromCatalog(options);
}
