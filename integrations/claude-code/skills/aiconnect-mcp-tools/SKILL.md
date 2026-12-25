---
name: aiconnect-mcp-tools
description: Turn a website's server, API or services into an MCP server whose tools a visitor's own AI calls through AI Connect, and design those tools so a model uses them well. Works from the site's routes and services or from an OpenAPI file. Use when building or reviewing the MCP server behind a site's AI mode or chat, exposing a catalogue, search, booking or account features to AI, converting a REST API or OpenAPI description into MCP tools, writing tool names, descriptions and input schemas, or when the user mentions McpToolSource, an AI native website, or making a site's data usable by AI.
metadata:
  author: TensorPass
  version: "0.2.3"
---

# Turn a site's server into MCP tools for AI Connect

On a site using AI Connect, the conversation runs in the page and the visitor's model answers through the AI Wallet extension. The model reaches the site's data only through tools. The page reads them from the site's MCP server with `McpToolSource`, and the SDK's tool loop calls them when the model asks. The same server works as a connector in Claude, ChatGPT and other MCP clients.

The full guide is on this site at `/docs/guides/mcp-tools` (Markdown at `/docs/guides/mcp-tools.md`).

## Files in this skill

| File | Role |
| --- | --- |
| `scripts/openapi-inventory.mjs` | Lists every operation of an OpenAPI 3 file as a table: method, path, parameters, body, authentication, read or write |
| `scripts/mcp-check.mjs` | Lists the server's tools, reviews them against the design rules below, calls them and reports each result |
| `scripts/mcpClient.mjs` | The small MCP client the check uses, with no dependency |

## 1. Inventory what the server can do

- **Routes in the codebase.** Read the route definitions: `app/**/route.ts` and server actions in Next.js, `router.get(...)` in Express or Fastify, `urls.py` in Django, `config/routes.rb` in Rails. Follow each route to the service function it calls.
- **An OpenAPI description.** `node <skill>/scripts/openapi-inventory.mjs openapi.json` prints one row per operation. Convert YAML first with `npx js-yaml openapi.yaml > openapi.json`. A parameter shown as `$ref …` is a reference the script could not read as a parameter, and stderr names it: read it in the description by hand.

Sort every capability into one of four groups:

| Group | Examples | Becomes |
| --- | --- | --- |
| Public read | Catalogue, search, availability, prices, opening hours, FAQ | Tools, first |
| The visitor's own data | Their orders, bookings, account | Tools that check the visitor's session on the server |
| Actions | Book, order, send a message | Tools added later, with server validation and a confirmation in the page |
| Internal | Admin, reports, other users' data, settings | Stays off the MCP server |

## 2. Shape the tools around what visitors ask

Each tool answers a task a visitor brings, and may draw on several endpoints. Three to eight tools cover most sites:

- one search tool with the filters visitors name (city, category, price, date), in place of several list endpoints;
- one tool that lists the accepted values of those filters;
- one tool that returns an item by its identifier, with the details the listing leaves out.

Call the service layer directly when the server lives in the same codebase: the same validation and access rules, with no HTTP round trip. When the API lives elsewhere, call it with `fetch` from the MCP server with the server's own credentials, kept in the server's environment. In both cases build each result from the public fields by name, and include the identifier the next tool takes and the item's page URL.

## 3. Serve the server

1. Serve it on the site's own origin, at a path such as `/api/mcp`, so the browser needs no CORS setup. If the server runs elsewhere, relay that path to it from the site.
2. Make it stateless: for each POST, build a new `McpServer` and a `WebStandardStreamableHTTPServerTransport` (or `StreamableHTTPServerTransport` in Node frameworks) with `sessionIdGenerator: undefined`, and leave `enableJsonResponse` out. The transport then answers each POST with an event stream that carries the call's progress notifications before its result and closes once the result is sent. With `enableJsonResponse: true` the transport drops every notification of a call, so a tool that runs past 60 seconds is cut, as the section on how the SDK reads tools explains. Answer GET and DELETE with 405.
   Next.js route handlers, Cloudflare Workers, Vercel functions and Node servers all stream such an answer as it is written. A tool that runs for minutes also needs its host to keep the request open that long: on Vercel the function's `maxDuration` ends it. A proxy that buffers whole answers holds the progress back, so the transport sends `X-Accel-Buffering: no` for nginx, and another buffering proxy needs streaming turned on for the route.
3. Tools that read published data need no authentication. Rate limit each visitor address (60 requests a minute is a good start) and cap the request body.
4. Register each tool with `server.registerTool(name, { title, description, inputSchema, annotations }, handler)`, input schemas in zod, and `annotations: { readOnlyHint: true, openWorldHint: false }` on read only tools.
5. Serve the visitor's own data and the back office from the same server, by level. For each request, read the site's session as its other routes do and register only the tools of the caller's level (public, signed in, staff), so `tools/list` shows a visitor what they may call. The page's requests carry the site's cookies; a site whose login is a bearer token gives `McpToolSource` a `fetch` option that adds it. On a cookie session, also check that the `Origin` header is the site's own and that the cookie is `SameSite=Lax` or `Strict`, since another site can post to the route with the cookie. A tool that acts returns a proposal the page shows as a card, and the visitor's click sends it through the site's own route. Before the server serves anything beyond public tools, harden the site's login with the `aiconnect-auth` skill.
6. Check each result with `checkToolResult(text, policy)` from `@tensorpass/aiconnect` before it returns, with the policy of the `aiconnect-hardening` skill, so no internal name leaves the server. Before the server goes public, run that skill's pen test: it checks what the tools return, the bounds of every input, and the rate limit.
7. Publish the server, so an app that opens the site, such as the TensorPass app, finds it with nothing to set up. Serve a [Server Card](https://github.com/modelcontextprotocol/experimental-ext-server-card) as `application/mcp-server-card+json` at a path such as `/mcp/server-card`, link to it from the page's `<head>` with `<link rel="mcp" href="/mcp/server-card">`, and serve a domain-wide AI Catalog ([SEP-2127](https://modelcontextprotocol.io/seps/2127-mcp-server-cards)) as `application/ai-catalog+json` at `/.well-known/ai-catalog.json` that points to the card. The card's `remotes` entry gives the full Streamable HTTP endpoint URL (`https:` in production, or `http:` on a local `http:` page) with no `{variable}` placeholders and no required headers. Build it from the address the site is configured with, so the card of a development server names that server.

   Server Card (`/mcp/server-card`, `Content-Type: application/mcp-server-card+json`):

   ```json
   {
     "$schema": "https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json",
     "name": "example.com/events",
     "title": "Events",
     "version": "1.0.0",
     "description": "Search upcoming events by city and date.",
     "remotes": [
       { "type": "streamable-http", "url": "https://example.com/api/mcp" }
     ]
   }
   ```

   AI Catalog (`/.well-known/ai-catalog.json`, `Content-Type: application/ai-catalog+json`):

   ```json
   {
     "specVersion": "1.0",
     "entries": [
       {
         "identifier": "urn:air:example.com:mcp:events",
         "type": "application/mcp-server-card+json",
         "url": "/mcp/server-card"
       }
     ]
   }
   ```

## 4. Design the tools for a model

The model reads only names, descriptions and input schemas. Everything it needs has to be in that text.

- **Name tools after what they do:** a verb and a noun in snake case (`search_events`, `get_event`, `list_categories`), so descriptions and the system prompt can refer to them.
- **Give the accepted values:** add a tool that lists the values the catalogue holds (cities, categories, price scale) and point the search tool's fields to it. Put fixed sets in the schema as enums.
- **Explain every value:** an enum says which values exist; its description says what each one means and when to leave the field out. An unexplained value is a common cause of empty results.
- **Ask for the filters the visitor named:** say in the description that each filter narrows the results and that only the filters the visitor asked for should be sent.
- **Bound every input:** cap string lengths, array sizes and `limit` in the schema. Return a short list by default (12, at most 25); results count against the visitor's plan.
- **Take no address from the model:** a parameter holding a URL, an endpoint or a webhook lets the model send data to any server.
- **Decide what empty means:** a search with no match returns `[]`, and its description says what to do next ("If nothing matches, relax a filter"). A lookup of a missing item returns an error result with a short reason.
- **Return what the next step needs:** include the identifiers the next tool takes (such as a slug) and the page URL of each item.

## 5. Annotate what each tool does

Give every tool the MCP annotations of what it does. A chat with tool approval reads them: a tool annotated `readOnlyHint: true` runs with no card and no classifier unless the model judges that a call changes data, and every other tool counts as one that changes data. Never put `readOnlyHint: true` on a tool that writes: the model reads the label as a claim and sends such a call to the card, and the label then only hides what the tool does. Set `readOnlyHint: true` on searches, lists and lookups; `destructiveHint: true` on a tool that deletes or overwrites; `idempotentHint: true` when a second identical call changes nothing more; `openWorldHint: true` when the tool reaches outside the site, such as an email or a payment provider. Give each tool a `title`, which the approval card shows.

```ts
server.registerTool('search_events', {
  title: 'Search events',
  description: 'Search the events by city and date. Leave out a filter the visitor did not name.',
  inputSchema: { city: z.string().max(80).optional(), from: z.string().date().optional() },
  annotations: { readOnlyHint: true },
}, searchEvents);

server.registerTool('book_tickets', {
  title: 'Book tickets',
  description: 'Book tickets for one event and charge the visitor\'s saved card. Call it only when the visitor asks.',
  inputSchema: { eventSlug: z.string().max(120), seats: z.number().int().min(1).max(8) },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
}, bookTickets);
```

Then name in the page's `approval` rules the tools the site always confirms with the visitor, whatever the mode: `{ tool: 'book_tickets', effect: 'ask' }`, `{ tool: 'refund_*', effect: 'ask' }`, or `{ tool: 'book_tickets', when: (args) => Number(args.seats) > 4, effect: 'ask' }` for a condition on the arguments. A rule with `effect: 'deny'` keeps a tool from running from the chat at all. A rule with `effect: 'verify'` asks the visitor's second factor first, and `effect: 'cosign'` hands the call to a second person the site names; the tool's handler then reads the one time approval token in the call's `_meta` and checks it before it writes:

```ts
import { APPROVAL_TOKEN_META, verifyApprovalToken } from '@tensorpass/aiconnect/approval-token';

server.registerTool('issue_refund', { description: 'Refund an order', inputSchema }, async (args, extra) => {
  const token = extra._meta?.[APPROVAL_TOKEN_META];
  await verifyApprovalToken(String(token ?? ''), { toolName: 'issue_refund', arguments: args, visitorId: session.id },
    { key: APPROVAL_KEY, store });
  return refund(args);
});
```

`verifyApprovalToken` throws an `ApprovalTokenError` for a missing, forged, expired or spent token, or one for other arguments or another visitor, so the write never runs without the check the rule asked for. The kinds of action the SDK advises confirming are in `CONFIRMED_ACTIONS` of `@tensorpass/aiconnect/approval`: spending money or creating a charge, a message or an email to someone other than the visitor, a deletion, a change of permissions, team, account or settings, a public post, and anything that cannot be undone. Annotations are the server's own word and the page reads them as given, so the server still checks the visitor's rights on every call.

The chat keeps every completed step and tells the model when an action's outcome is unknown: it saves the model's answer that asks for tools before any of them runs and each result as it returns, and a call whose result never came reads to the model as interrupted with an unknown outcome, so the model checks before doing it again. This stops most repeats. It cannot guarantee that an action runs once, since the page can close after the server acted and before its answer arrived. A tool that spends money, or changes something that must not happen twice, therefore takes an `ask` rule, which shows a card for each call, or a `verify` rule whose handler checks the one time approval token as above. The token is bound to the tool, the hash of its arguments, the visitor and an expiry, and `verifyApprovalToken` refuses it when it is used again, so a second identical action needs a second approval. The handler may also refuse the same action from the same visitor within a short window, such as a second identical order within a minute.

The browser may also send one call twice by itself. When a connection drops before the answer, it sends the request again on another connection, and the page never knows: on 24 December 2026, in Chrome 159, one approved order reached a test shop three times within 12 milliseconds. `McpToolSource` therefore gives each call an idempotency key, 16 random bytes in the call's `_meta` under `app.tensorpass/idempotencyKey` (`IDEMPOTENCY_KEY_META`), and every copy of the call carries the same key. The handler keeps the key with what it wrote, writes nothing for a key it already holds, and answers with the first result:

```ts
import { randomUUID } from 'node:crypto';
import { IDEMPOTENCY_KEY_META } from '@tensorpass/aiconnect/approval-token';

server.registerTool('place_order', { description: 'Place an order', inputSchema }, async ({ title }, extra) => {
  const key = String(extra._meta?.[IDEMPOTENCY_KEY_META] ?? randomUUID());
  // `idempotency_key` is a unique column, so the database refuses a second order for a copy of the call.
  await db.query(
    'INSERT INTO orders (idempotency_key, visitor_id, title) VALUES ($1, $2, $3) ON CONFLICT (idempotency_key) DO NOTHING',
    [key, visitorId, title],
  );
  const { rows } = await db.query(
    'SELECT number FROM orders WHERE idempotency_key = $1 AND visitor_id = $2', [key, visitorId],
  );
  return { content: [{ type: 'text', text: `Order ${rows[0].number} is placed` }] };
});
```

A tool that charges a card passes the same key to its payment provider, such as Stripe's [`idempotencyKey`](https://docs.stripe.com/api/idempotent_requests) option. A tool under a `verify` or `cosign` rule reads the key before the approval token, since the first copy spent the token and the next one would read as refused. A server that ignores the key works as before, with no protection against a copy. A new request from the visitor, or from the model, is a new call with a new key, so the approval rule above still guards it. A `ToolSource` of the site that calls its own API draws a key per `callTool` and sends it with each request.

## How the SDK reads tools

- `listTools()` keeps each tool's `title` and its four annotation hints. The model receives only the name, the description and the input schema.
- `new McpToolSource(url, clientName)`: a relative `url` resolves against the page where the source is built. A source built during a server render keeps a relative `url` as given and fails only if it is used there, so a component that also renders on the server can build its source at module level. It connects over Streamable HTTP on first use and reuses the connection.
- `listTools()` reads the tool list at each question, on the connection the source keeps, so a visitor who signs in gets the tools of their account. Create the source once per page. Stop cancels a reading still running.
- A server that sets a cache lifetime on `tools/list` (`cacheHints` of the 2026-07-28 revision) has its list reused until that lifetime ends. A page that signs the visitor in or out without loading a new page calls `authorizationChanged()` on its source then, and the next question reads the list of the new login. A module given `mcp` builds its own source, so such a page passes its source as `tools`.
- `callTool` returns a result of text blocks as their text, joined with line breaks. A result with any other block (an image, a sound, a resource link, an embedded resource) or with `structuredContent` that no text block holds reaches the model as one JSON document: `{"content": [...], "structuredContent": ...}`, where a text block in JSON gives its value, a resource link gives its `name`, `title`, `uri`, `description` and `mimeType`, an embedded resource gives its `uri`, `mimeType` and `text`, and an image, a sound or a binary resource gives its `mimeType` and `size` in bytes without its data, which the model does not receive. `structuredContent` alone reaches the model as its JSON. Return data as text, usually JSON, or as `structuredContent`.
- The answer guard allows a link to an address a result gives as a whole JSON field, so the `uri` of a resource link or of an embedded resource is a link the answer may give.
- A result with `isError: true` reaches the model as `Tool error: ` followed by its text.
- A call waits 60 seconds for an answer, and each progress notification the server sends restarts those 60 seconds, with no total limit. Every call carries a `progressToken` in its `_meta`, so a tool that runs longer than a few seconds sends `notifications/progress` with that token every 20 seconds or so until it returns. The progress is shown nowhere. A call that hears nothing for 60 seconds is cancelled on the server: a server of the 2025 revisions receives `notifications/cancelled`, and one of the 2026-07-28 revision sees the request's stream close. The model reads such a call as interrupted with an unknown outcome, and so a call whose answer was lost to the network, to a visitor who left the page or to a gateway's 5xx status. A tool may run as a task instead. On the 2026-07-28 revision, declare the extension `io.modelcontextprotocol/tasks` in the server's capabilities, answer `tools/call` with a task (`resultType: "task"`), serve `tasks/get` and `tasks/cancel`, and on the `subscriptions/listen` stream that names the task's id, acknowledge with that id among `notifications.taskIds` and push each state of the task as `notifications/tasks`, the completed state with its result. Keep that stream open while the task works: the client reads the task once at each acknowledgement and reopens a dropped stream six times at most, and an acknowledgement that leaves the task out reads as interrupted. On 2025-11-25, give the tool `execution: { taskSupport: 'optional' }` and answer `tasks/result` once the task ends; keep tasks across sessions, since a page that loads again opens a new one. `McpToolSource` resumes the call after a reload from the task it recorded, so a page that loads again waits for the same task.
- The loop calls tools in the order the model asks, then sends the conversation back, up to 6 steps by default (`maxSteps` of `runConversation`); the last step offers no tools.

## Write the system prompt with the tools

Name the tools in the order to use them, ask the model to call the values tool once at the start, to send only the filters the visitor gave, to relax one filter after an empty search, and to answer from tool results only. AI Connect's modules wrap this prompt and every tool result in salted envelopes on their own; the `aiconnect-hardening` skill tunes those guards and checks the results on the server.

## Check it works

1. Review and call the server:

   ```bash
   node <skill>/scripts/mcp-check.mjs --url http://localhost:3000/api/mcp --calls calls.json
   ```

   `calls.json` lists realistic calls with what each should give: `[{ "tool": "search_events", "args": { "city": "Lyon" }, "expect": "results" }, { "tool": "search_events", "args": { "city": "Nowhere" }, "expect": "empty" }, { "tool": "get_event", "args": { "slug": "missing" }, "expect": "error" }]`. Every design finding and every unexpected answer fails the check.
2. On the site, with AI Wallet connected, ask questions that use each filter. Read the tool calls in the chat's turns: the model should send only the filters you asked for.
3. Ask for something the catalogue does not hold and check the model relaxes a filter and searches again.
4. Check that `discoverMcpServer` from `@tensorpass/aiconnect` reads both the page's `<link rel="mcp">` Server Card and the origin's `/.well-known/ai-catalog.json` and returns your `/api/mcp` endpoint for each:

   ```ts
   import { discoverMcpServer } from '@tensorpass/aiconnect';

   const origin = 'http://localhost:3000';
   const viaLink = await discoverMcpServer({ origin, links: ['/mcp/server-card'] });
   const viaCatalog = await discoverMcpServer({ origin });
   console.log({ viaLink, viaCatalog });
   ```

   Both calls return the `url` of the card's `remotes`, here `endpoint: 'http://localhost:3000/api/mcp'` on a development server, with `found: 'link'` for the first and `found: 'catalog'` for the second. An endpoint on another host means the card holds a fixed address, such as the `https://example.com/api/mcp` of the sample.
