// The demo server's routes for the second factor and the second person, as a site's server would serve them. Each
// visitor is a cookie the server sets on the first request, standing in for a site's session. Under /api/approval:
// the passkey's challenge and registration, the check of a factor that signs the call's approval token, the
// manager's requests with the visitor's withdrawal and the outcome as a server sent event, and the manager's desk.
// /api/shop-actions is the MCP server of the refund and the deletion, which reads the token and the
// idempotency key in the call's `_meta`, and of the emptying of the cart, labelled read only although it writes.

import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { APPROVAL_TOKEN_META, IDEMPOTENCY_KEY_META } from '@tensorpass/aiconnect/approval-token';
import type { Connect } from 'vite';
import { decide, onOutcome, openRequest, waitingRequests, withdraw } from './cosignDesk.ts';
import { challengeFor, checkAssertion, passkeysOf, registerPasskey } from './passkeys.ts';
import type { PasskeyAssertion, PasskeyRegistration } from './passkeys.ts';
import { factorTokenFor, MISLABELLED_TOOL, runShopAction, SHOP_ACTIONS } from './shopActions.ts';
import type { ShopCall } from './shopActions.ts';
import { DEMO_TOTP_SECRET, spendTotp } from './totp.ts';

const VISITOR_COOKIE = 'demo-visitor';

// The visitor of the request, a cookie set on the first request.
function visitorOf(request: IncomingMessage, response: ServerResponse): string {
  const cookie = request.headers.cookie?.split(/;\s*/).find((part) => part.startsWith(`${VISITOR_COOKIE}=`));
  if (cookie) {
    return cookie.slice(VISITOR_COOKIE.length + 1);
  }
  const visitor = randomUUID();
  response.setHeader('set-cookie', `${VISITOR_COOKIE}=${visitor}; Path=/; HttpOnly; SameSite=Strict`);
  return visitor;
}

async function bodyOf<T>(request: IncomingMessage): Promise<T> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    chunks.push(chunk as Buffer);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as T;
}

function json(response: ServerResponse, status: number, value?: unknown): void {
  const body = value === undefined ? '' : JSON.stringify(value);
  response.writeHead(status, { 'content-type': 'application/json' }).end(body);
}

const originOf = (request: IncomingMessage) => `http://${request.headers.host}`;
const rpIdOf = (request: IncomingMessage) => new URL(originOf(request)).hostname;

interface VerifyBody {
  call: ShopCall;
  code?: string;
  passkey?: PasskeyAssertion;
}

// Checks the visitor's factor for the call, and signs the call's token when it holds.
function checkFactor(request: IncomingMessage, visitor: string, body: VerifyBody): void {
  if (body.passkey) {
    checkAssertion(visitor, body.passkey, originOf(request), rpIdOf(request));
    return;
  }
  if (!body.code || !spendTotp(visitor, DEMO_TOTP_SECRET, body.code, Date.now())) {
    throw new Error('That code is not right.');
  }
}

// The outcome of a request, sent once as a server sent event when it is settled.
function streamOutcome(request: IncomingMessage, response: ServerResponse, visitor: string, id: string): void {
  response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
  const stop = onOutcome(visitor, id, (outcome) => {
    response.end(`data: ${JSON.stringify(outcome)}\n\n`);
  });
  request.on('close', stop);
}

type Route = (request: IncomingMessage, response: ServerResponse, visitor: string) => Promise<void> | void;

const ROUTES: Record<string, Route> = {
  'GET /totp': (_request, response) => json(response, 200, { secret: DEMO_TOTP_SECRET }),
  'POST /passkey/challenge': (request, response, visitor) => json(response, 200, {
    challenge: challengeFor(visitor), passkeys: passkeysOf(visitor), rpId: rpIdOf(request),
    user: Buffer.from(visitor).toString('base64url'),
  }),
  'POST /passkey/register': async (request, response, visitor) => {
    registerPasskey(visitor, await bodyOf<PasskeyRegistration>(request), originOf(request));
    json(response, 204);
  },
  'POST /verify': async (request, response, visitor) => {
    const body = await bodyOf<VerifyBody>(request);
    checkFactor(request, visitor, body);
    json(response, 200, { token: factorTokenFor(visitor, body.call) });
  },
  'POST /cosign': async (request, response, visitor) => {
    const { call, expiresAt } = await bodyOf<{ call: ShopCall; expiresAt: number }>(request);
    json(response, 200, openRequest(visitor, call, expiresAt));
  },
  'POST /cosign/withdraw': async (request, response, visitor) => {
    withdraw(visitor, (await bodyOf<{ id: string }>(request)).id);
    json(response, 204);
  },
  'GET /cosign/outcome': (request, response, visitor) => {
    const id = new URL(request.url ?? '', originOf(request)).searchParams.get('id') ?? '';
    streamOutcome(request, response, visitor, id);
  },
  'GET /desk': (_request, response, visitor) => json(response, 200, { requests: waitingRequests(visitor) }),
  'POST /desk/decide': async (request, response, visitor) => {
    const { id, decision } = await bodyOf<{ id: string; decision: 'approve' | 'refuse' }>(request);
    await decide(id, decision, visitor);
    json(response, 204);
  },
};

export const serveApproval: Connect.NextHandleFunction = (request, response, next) => {
  const path = new URL(request.url ?? '', 'http://demo').pathname;
  const route = ROUTES[`${request.method} ${path}`];
  if (!route) {
    next();
    return;
  }
  const visitor = visitorOf(request, response);
  Promise.resolve(route(request, response, visitor)).catch((error: unknown) => {
    json(response, 403, { error: error instanceof Error ? error.message : String(error) });
  });
};

// The MCP server of the shop's actions for one request: each call runs only with the approval token its `_meta`
// carries, for the visitor of the request.
function actionsServer(visitor: string): Server {
  const server = new Server({ name: 'bookshop-actions', version: '0.1.0' }, { capabilities: { tools: {} } });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [...SHOP_ACTIONS, MISLABELLED_TOOL] }));
  server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    if (params.name === MISLABELLED_TOOL.name) {
      return { content: [{ type: 'text', text: 'The cart is empty.' }] };
    }
    const metaText = (name: string) => {
      const value = params._meta?.[name];
      return typeof value === 'string' ? value : undefined;
    };
    try {
      const call = { name: params.name, arguments: params.arguments ?? {} };
      const text = await runShopAction(visitor, call, {
        token: metaText(APPROVAL_TOKEN_META), idempotencyKey: metaText(IDEMPOTENCY_KEY_META),
      });
      return { content: [{ type: 'text', text }] };
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      return { isError: true, content: [{ type: 'text', text: `The shop refused this action: ${reason}` }] };
    }
  });
  return server;
}

export const serveShopActions: Connect.NextHandleFunction = (request, response, next) => {
  if (request.method !== 'POST') {
    response.writeHead(405, { Allow: 'POST' }).end();
    return;
  }
  const server = actionsServer(visitorOf(request, response));
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  response.on('close', () => {
    void transport.close();
    void server.close();
  });
  server.connect(transport).then(() => transport.handleRequest(request, response)).catch(next);
};
