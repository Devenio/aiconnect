// The MCP servers the page's tool sources connected to, which a site with a site key announces to TensorPass
// (siteBeacon.ts). The record lives in a module of its own with no import, so a site that loads the tool source
// alone, from `@tensorpass/aiconnect/mcp`, loads nothing of the client with it. The module runs once a document,
// so every tool source and every client of the page share the record. A page announces 2 servers at most, each
// of 300 characters at most.

const servers = new Set<string>();
const listeners = new Set<() => void>();
const MAX_SERVERS = 2;
const MAX_ADDRESS = 300;

// The address of an MCP server as the announcement carries it, or null for a server the page does not announce:
// one that is not on https, or on another host than the page's own, a subdomain included, since TensorPass keeps
// an announced address on the key's own host alone. The query and the fragment are left out, since a site may
// write a token there. TensorPass keeps an address only when the site's own scripts hold its path as a string,
// read with no cookie, so an address one visitor alone holds, as one with a token in its path, is never kept.
export function announcedMcpAddress(server: string | URL, page: string | undefined): string | null {
  if (!page) {
    return null;
  }
  let url: URL;
  let pageUrl: URL;
  try {
    url = new URL(server, page);
    pageUrl = new URL(page);
  } catch {
    return null;
  }
  const onPageHost = url.hostname === pageUrl.hostname;
  const address = `${url.origin}${url.pathname}`;
  return url.protocol === 'https:' && onPageHost && address.length <= MAX_ADDRESS ? address : null;
}

// Called by a tool source once it connected to its MCP server.
export function mcpServerConnected(server: string | URL, page = globalThis.location?.href): void {
  const address = announcedMcpAddress(server, page);
  if (address && (servers.has(address) || servers.size < MAX_SERVERS)) {
    servers.add(address);
    listeners.forEach((listener) => listener());
  }
}

export const connectedMcpServers = (): ReadonlySet<string> => servers;

// Calls the listener each time a tool source connected to a server the page announces.
export function onMcpServerConnected(listener: () => void): void {
  listeners.add(listener);
}
