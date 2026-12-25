---
name: aiconnect-integrate
description: Add AI Connect to a website so its AI features run on each visitor's own AI plan (ChatGPT, Claude, Gemini and others) through the AI Wallet browser extension or the TensorPass app, or on the visitor's OpenRouter or TensorPass account without them, with no API key on the server and no inference bill. Sets up the site's public TensorPass site key, which every site needs for the free answers, Sign in with TensorPass, Explore and the connector for Claude and ChatGPT, through the account MCP server at plan.tensorpass.app. Use when adding an AI chat, an AI mode or an assistant to a React, Next.js or plain JavaScript site with AI Connect, when moving a site that already uses the OpenAI SDK, the Anthropic SDK, Google Gen AI, the Vercel AI SDK, LangChain, LlamaIndex or Mastra onto the visitor's own AI, or when the user mentions AI Connect, AI Wallet, AiConnectProvider, AiChatPanel, AiChatPopup, AiChatInline, AiChatPage, AiSearch, aiconnect-chat, useAiChat, McpToolSource or aiconnect.fetch.
metadata:
  author: TensorPass
  version: "0.4.23"
---

# Add AI Connect to a site

AI Connect lets a site's AI features answer on the visitor's own AI account. A visitor with the AI Wallet extension, or with the TensorPass app on an iPhone or an iPad, keeps their accounts there: the site sends its chat to the wallet, which answers with the visitor's AI, and the site receives no key. A visitor without either signs in with OpenRouter, or with the TensorPass plan when the site has a site key, in a popup the page opens; the page then calls that provider itself with a credential kept in the site's `localStorage`. On both paths the site pays no inference. The site lists what it can do as tools on an MCP server. The visitor's model calls those tools.

The full docs are on this site at `/docs`, with a Markdown copy of every page at the same address followed by `.md`, and an index at `/llms.txt`.

## First, look for an AI SDK already in the project

Read the project's `package.json`. If it depends on `openai`, `@anthropic-ai/sdk`, `@google/genai`, `ai` or an `@ai-sdk/*` provider, `@langchain/openai` or another `@langchain/*` chat model, `@llamaindex/openai` or `@mastra/core`, the site already calls a model: keep that code and follow "Sites that already use an AI SDK" below. Otherwise follow "Steps".

## Before you start

- React 19 or later for the React package. Plain JavaScript works with `@tensorpass/aiconnect` alone.
- To try it: Chrome with AI Wallet installed and one account connected in the wallet.
- AI Wallet answers pages on HTTPS and on `http://localhost` or `http://127.0.0.1`.

## Steps

1. Install the packages.

   ```bash
   npm install @tensorpass/aiconnect @tensorpass/aiconnect-react
   ```

   `@tensorpass/aiconnect-react` brings `@tensorpass/aiconnect-design` with it. Plain JavaScript installs `@tensorpass/aiconnect` alone.

2. Set up the site key before you write the client. Every site needs one. From version 0.1.25 of the SDK the key turns on four things for the site:

   - **The free answers**: a visitor who has neither AI Wallet nor a signed in account gets 3 answers in 24 hours on the site, then the invitation to sign in.
   - **Sign in with TensorPass** in the connect window, beside Sign in with OpenRouter.
   - **The listing in Explore**, the suggestions of sites in the TensorPass app.
   - **The connector**: TensorPass's connector for Claude and ChatGPT reaches the site's MCP tools at the address the page announces with the key.

   On an admin panel, a back office or any page behind the site's own login, build the client with `freeAnswers: false` (`free-answers="false"` on the Web Components). Its questions and tool results carry the site's own data, which the free answers would send to free models whose providers may train on them. The page keeps the sign in, Explore and the connector.

   A client built without the key writes a warning to the browser's console. Do not skip this step. When the developer cannot sign in to TensorPass now, finish the other steps, then tell them the integration stays incomplete until the key is set. Give them the command `npx @tensorpass/aiconnect site-key <domain>` and the page https://plan.tensorpass.app/sites.

   - If the TensorPass account MCP server is not among your MCP servers, add it, then ask the developer to sign in when the browser opens. In Claude Code: `claude mcp add --transport http tensorpass https://plan.tensorpass.app/mcp`, then `/mcp` to sign in. In Codex: a `[mcp_servers.tensorpass]` table with `url = "https://plan.tensorpass.app/mcp"` in `~/.codex/config.toml`, then `codex mcp login tensorpass`.
   - Ask the developer for the site's production domain, such as `shop.example`, if the project does not name it. Ask for the site's category in Explore, the TensorPass app's suggestions of sites, among `shopping`, `food`, `travel`, `finance`, `news`, `learning`, `productivity`, `developers`, `entertainment` and `health`, and one line on what a visitor does on the site with its AI. Call `create_site_key` with `{ "domain": "shop.example", "category": "shopping", "line": "..." }` once they approved the sign in. The tool reads the site's name and icon from its pages and says what the listing still lacks. Call `list_site_keys` first and reuse a key the account already holds for that domain.
   - Without an MCP client, run `npx @tensorpass/aiconnect site-key shop.example`. It opens TensorPass's sign in in the developer's browser and prints the address too; give it to the developer when no browser opens. The command prints the key once they approve.
   - The developer can also create the key by hand: signed in at https://plan.tensorpass.app/sites, the page Your sites creates, copies and revokes keys. Send them there when they prefer it to the agent.
   - **Publish the key on the domain, whichever way the key was created. Do not skip this step.** Explore lists the site only once its domain states the key, and until then the key's page at https://plan.tensorpass.app/sites shows the tag Waiting for the domain. Add the line `tensorpass-key=<key>` to `public/.well-known/tensorpass-site.txt`, or to the path the framework serves as `https://<domain>/.well-known/tensorpass-site.txt`. The developer can publish the same line as a TXT record named `_tensorpass.<domain>` in place of the file. TensorPass lists nothing for a key that appears in the page alone. When you cannot change what the domain serves, as on WordPress or Shopify, give the developer the exact line and the record's name, and say in your last message that this step is theirs.
   - Write the key to the stack's env file and pass it to the client. The key starts with `tpk_` and is public, so it belongs in the browser bundle:

     | Stack | Env file line | Client |
     | --- | --- | --- |
     | Next.js | `NEXT_PUBLIC_TENSORPASS_SITE_KEY=tpk_...` in `.env.local` | `new AiConnect({ siteKey: process.env.NEXT_PUBLIC_TENSORPASS_SITE_KEY })` |
     | Vite (React, Vue, Svelte) | `VITE_TENSORPASS_SITE_KEY=tpk_...` in `.env.local` | `new AiConnect({ siteKey: import.meta.env.VITE_TENSORPASS_SITE_KEY })` |
     | Web Components | none | `site-key="tpk_..."` on each element, or `data-site-key="tpk_..."` on the elements script |
     | WordPress, Shopify | none | the plugin's or the app embed's Site key setting |

     Add the same variable to the host's environment settings for production builds, and to `.env.example` when the project keeps one.
   - When the developer builds the site for a client and wants the developer's share, ask for their payout address, a Solana address paid in USDC or a Bitcoin address paid in BTC, and pass it as `devId` beside the key: `new AiConnect({ siteKey, devId: '<address>' })`, `dev-id="<address>"` on each Web Component or `data-dev-id` on the elements script, or the Developer ID setting of the WordPress plugin and of the Shopify app embed. The site then earns 2.5 percent for 2 years and the developer 2.5 percent for as long as the site sends it. The developer checks the address and its earnings at https://plan.tensorpass.app/developers.
   - Give the sign ins a return page that does nothing else, and pass it as `signInCallback`, so the popup never loads the whole site. In Next.js, add `app/aiconnect/callback/page.tsx` with `robots` set to noindex, rendering a client component that calls `finishSignIn()` from `@tensorpass/aiconnect/callback` in a `useEffect`, and build the client with `new AiConnect({ siteKey, signInCallback: '/aiconnect/callback' })`. In Vite, add a second HTML entry, such as `callback.html`, whose module script imports and calls `finishSignIn()`. For Web Components, serve a static page with `<script src="/aiconnect-callback.js"></script>` (built beside the elements script) and set `data-sign-in-callback` on the elements script.
   - The provider returns to that page with `code` and `state` (or `error` and `state`) in the query string, as OAuth 2 with PKCE does, and the page that started the sign in receives them too when the browser blocks the popup. The client removes them from the address as it reads them. A project whose rules forbid query strings records an exception for these three parameters on those pages.
   - The key works on the domain and on `http://localhost` and `http://127.0.0.1` at once. The domain proof (`start_domain_proof`, `check_domain_proof`) is for the revenue share payouts only: offer it, and skip it unless the developer wants the payouts. The proof and the balance are also on https://plan.tensorpass.app/sites.

3. Create one client with the site key and wrap the app. Import the connect window's stylesheet once. Read the key from the env variable of step 2's table for the stack; Next.js reads `process.env.NEXT_PUBLIC_TENSORPASS_SITE_KEY` as below.

   ```tsx
   import { AiConnect } from '@tensorpass/aiconnect';
   import { AiConnectProvider } from '@tensorpass/aiconnect-react';
   import '@tensorpass/aiconnect-react/styles.css';

   const client = new AiConnect({ siteKey: process.env.NEXT_PUBLIC_TENSORPASS_SITE_KEY });

   root.render(
     <AiConnectProvider client={client}>
       <App />
     </AiConnectProvider>,
   );
   ```

   A visitor who approved the site before is connected a moment after the page loads, with no click.

4. Add an interface module where the AI feature goes. Each module uses the visitor's AI or the site's free answers. It calls the site's MCP tools, streams the answer, shows each tool call while it runs, names the account that answers and offers Stop. When neither can answer, it offers to connect. Pick the form that fits the site:

   | Form | Component |
   | --- | --- |
   | A chat docked in a side panel at the page's edge | `AiChatPanel` |
   | A floating button that opens a chat popup | `AiChatPopup` |
   | A chat inline in the page | `AiChatInline` |
   | A full page AI mode | `AiChatPage` |
   | A search bar that answers | `AiSearch` |

   ```tsx
   import { AiChatPopup } from '@tensorpass/aiconnect-react';

   const SYSTEM = 'You recommend books from this site\'s catalog. Always search the catalog before recommending.';

   export function Assistant() {
     return <AiChatPopup system={SYSTEM} mcp="/api/mcp" suggestions={['A calm book for tonight']} />;
   }
   ```

   Every module takes `system`, `mcp` (or `tools`, a tool source built once outside render functions, such as `new McpToolSource('/api/mcp', 'My site', { fetch })` when the site's login is a bearer token the page must add to each request), `title`, `intro`, `placeholder`, `suggestions`, `toolLabels` (a plain name per tool), `renderToolResults(turn, { attachments })`, which draws a turn's tool results as the site's own cards and receives every file the visitor added so far (a card that sends a request with the visitor's photos reads them there), `credit`, the TensorPass mark and the line "AI features powered by TensorPass" under the question box in the page's language, linked to TensorPass with the site's host as the source and left out inside the TensorPass app's own browser, kept in Chrome on Android answered by the app (`credit={{ href }}` points the link at the site's own page; `<aiconnect-chat credit>` and `<aiconnect-search credit>` take it as an attribute), `footer`, the site's own line beside it such as a privacy note (nothing is drawn without it; `<aiconnect-chat>` takes a child with `slot="footer"`), and `attachments`, which lets the visitor drop, paste or attach images, PDFs and text files and dictate a question (`attachments={{}}` takes every kind; see `/docs/modules/attachments`). A file the visitor attaches, such as a list someone else wrote, can ask the model for a tool call, as a tool's result can, so a site that turns attachments on and has a tool that writes data or spends money needs an approval rule for that tool (step 9). The panel, the popup and the full page also take `open`, `onOpenChange` and `hideLauncher`, for a site that opens them from a button of its own. On a phone the panel and the popup take the whole screen and hold the page's scroll and position while they are open, and the full page mode does so on every screen, so the site adds no scroll lock of its own around them. The provider's `locale` (`en`, `fr`, `he`, `ar`, `zh`) sets their language. Every chat keeps its conversation for the tab's visit, so the chat of the next page takes it back: give two chats of one page different forms or different instructions. See `/docs/modules`.

5. For an interface the modules do not cover, build it on `useAiChat` and `useAiConnect` instead. Use `answering` to show the form to visitors who can ask for free as well as those who connected their AI. Keep Stop available while `busy` is true, even when the last free answer brings the count to zero.

   ```tsx
   import { useState } from 'react';
   import type { FormEvent } from 'react';
   import { McpToolSource } from '@tensorpass/aiconnect';
   import { useAiChat, useAiConnect } from '@tensorpass/aiconnect-react';

   const SYSTEM = 'You answer questions about this site. Always search the site before answering.';
   const tools = new McpToolSource('/api/mcp', 'My site');

   export function Chat() {
     const { openPicker } = useAiConnect();
     const { turns, send, stop, busy, error, answering, free } = useAiChat({ system: SYSTEM, tools });
     const [question, setQuestion] = useState('');

     const ask = (event: FormEvent<HTMLFormElement>) => {
       event.preventDefault();
       void send(question);
       setQuestion('');
     };

     return (
       <section>
         {turns.map((turn, index) => (
           <article key={index}>
             <p><strong>{turn.question}</strong></p>
             <p>{turn.answer}</p>
           </article>
         ))}
         {error ? <p role="alert">{error}</p> : null}
         {free?.left ? <p role="status">Free answers left: {free.left}</p> : null}
         {answering || busy ? (
           <form onSubmit={ask}>
             <input aria-label="Your question" value={question} disabled={busy} placeholder="Ask a question"
               onChange={(event) => setQuestion(event.target.value)} />
             {busy ? <button type="button" onClick={stop}>Stop</button> : <button type="submit">Send</button>}
           </form>
         ) : (
           <button type="button" onClick={openPicker}>Connect your AI</button>
         )}
       </section>
     );
   }
   ```

   Each turn holds the question, the answer as Markdown while it streams, and in `turn.tools` every tool call with its result, for the site's own cards.

   Next to `error`, when the last turn has `failed: true`, offer a Try again button that calls `dropFailedTurn()` and sends the turn's question again. An answer that failed after the model asked for tools leaves no failed turn: the chat saves the model's answer that asks for tools before they run and each result as it returns, so the visitor's next question reads what the tools did, such as an order placed. The same holds for an answer the guards or `stop()` stopped, and for one still running when the visitor leaves the page. A call whose result never came reads to the model as interrupted with an unknown outcome. A tool that must not run twice still takes an `ask` or `verify` rule, as the `aiconnect-hardening` skill explains.

   `openPicker` shows the connect window, which offers a visitor without the wallet its install and the web sign ins. `send` does not queue questions: disable the send button while `busy` is true.

6. Serve the site's tools as an MCP server on the site's own origin (for example `/api/mcp`). Use the `aiconnect-mcp-tools` skill for the server and the tool design rules, and the `aiconnect-rag-chatbot` skill for a chat that answers from the site's pages.

7. Match the modules and the connect window to the site's design system with the `--aic-*` CSS tokens (light, dark and right to left). See `/docs/guides/theming`.

8. If the site sends a Content-Security-Policy, add to its `connect-src` every address the page calls: the MCP server (`'self'` when it runs on the site's origin), `https://openrouter.ai` and `https://plan.tensorpass.app` when the site offers the web accounts, and the TensorPass app, which Use TensorPass reaches on an Android phone's loopback. Import the app's sources from the SDK (0.1.21 or later), so the policy follows the SDK if its ports change:

   ```ts
   import { LOCAL_CONNECT_SOURCES } from '@tensorpass/aiconnect/local-connection';

   const connectSources = ["'self'", 'https://openrouter.ai', 'https://plan.tensorpass.app', ...LOCAL_CONNECT_SOURCES];
   const connectSrc = `connect-src ${connectSources.join(' ')}`;
   ```

   The module holds no browser code, so `next.config.ts`, a `.mjs` config and a server middleware import it. A policy written in a Caddyfile or an nginx configuration takes the line `npx @tensorpass/aiconnect local-sources` prints. Each port is listed alone: a wildcard such as `ws://127.0.0.1:*` would let the page reach every service on the phone's loopback.

9. When a tool writes data, spends money, sends a message or changes an account, turn on tool approval. Pass `approval` to the module, to `useAiChat` or to `runConversation`. `'ask'` shows a card with Approve, Decline and "Always approve in this chat" for each call whose tool is not annotated `readOnlyHint: true`. `'auto'` lets a classifier on the visitor's own account allow or block each such call. `'trust'` runs them. Rules come first in every mode: `ask` shows a card even in Auto and Trust, and `deny` refuses the call even in Trust. Give `approvalDetails` to draw what a call will do from the site's own data.

   ```tsx
   <AiChatPanel
     system="You help customers of this bookshop. Place an order only when the visitor asks to buy."
     mcp="/api/mcp"
     approval={{
       mode: 'ask',
       rules: [
         { tool: 'refund_order', effect: 'ask' },
         { tool: 'delete_account', effect: 'deny' },
       ],
     }}
     approvalDetails={(call) => (call.name === 'place_order' ? <OrderSummary args={call.arguments} /> : undefined)}
   />
   ```

   A Web Component takes `approval="ask"`, `"auto"` or `"trust"`, and a policy with rules through its `approval` property. With `useAiChat`, each `turn.tools` entry carries `approval.status` and `decide('approve' | 'decline' | 'approveKind')` while its card waits, and `allowAnyway()` on a call the classifier blocked, so the site draws the card itself. The SDK adds an instruction to the site's prompt that makes the model say what it is about to do before such a call. A site that passes no `approval` runs every call at once, as before.

## Sites that already use an AI SDK

`AiConnect` exposes `fetch`, a function the AI SDKs accept in their options. It answers the SDK's requests through the visitor's wallet, in the SDK's own protocol, streamed or whole, so the SDK's tool loop, structured output and errors keep working. The wallet ignores the model the code names and the API key, which `sdkOptions` sets to the placeholder `aiwallet`.

1. Do steps 1 to 3 above: the packages, the site key, and one `AiConnect` client built with the key inside `AiConnectProvider`. Add an entry point that calls `openPicker` from `useAiConnect`, since a request from a site the visitor has not connected fails with status 401.
2. Find where the SDK's client is built and change only its options:

   | SDK | Client |
   | --- | --- |
   | `openai` | `new OpenAI(client.sdkOptions)` |
   | `@anthropic-ai/sdk` | `new Anthropic(client.sdkOptions)` |
   | `@google/genai` | `new GoogleGenAI({ apiKey: client.sdkOptions.apiKey, httpOptions: { fetch: client.fetch } })` |
   | `@ai-sdk/openai`, `@ai-sdk/anthropic`, `@ai-sdk/google` | `createOpenAI({ apiKey: client.sdkOptions.apiKey, fetch: client.fetch })`, and the same two options for `createAnthropic` and `createGoogleGenerativeAI` |
   | `@langchain/openai` | `new ChatOpenAI({ model, apiKey: client.sdkOptions.apiKey, configuration: client.sdkOptions })` |
   | `@llamaindex/openai` | `new OpenAI({ model, apiKey: client.sdkOptions.apiKey, additionalSessionOptions: client.sdkOptions })`, with the tool loop on `llm.chat` |

   A Mastra agent runs in Node only, so it cannot answer in the page: serve its tools with `MCPServer` from `@mastra/mcp` and run the conversation in the page with the Vercel AI SDK.

3. When the SDK call runs on the server (a Next.js Route Handler, an Express route), move it into a client component or a browser module: `aiconnect.fetch` answers in the browser only, and the call needs no key any more. Delete the route and the provider API key it read.
4. Keep the server's data access as tools on an MCP server on the site's origin, read them with `new McpToolSource('/api/mcp')`, and declare them in the SDK's tool format; each call goes to `source.callTool(name, args)`. Use the `aiconnect-mcp-tools` skill for the server.
5. Remove the features the wallet does not take, if the code uses them: `previous_response_id`, `conversation` or a stored `prompt` on the Responses API and Gemini's `cachedContent` (send the whole input), several answers per request, Gemini's enum answers (`text/x.enum`: ask for `application/json` with the enum in its schema), files or audio in messages, answers in audio or images, a provider's own server tools such as web search, and any other field `aiconnect.fetch` does not list, which gets a 400 that names it, such as `background` on the Responses API or `top_logprobs`. Sampling, reasoning and safety settings may stay: `seed`, the penalties, `logit_bias`, `reasoning_effort`, `verbosity`, the Responses API's `reasoning` and `truncation`, Anthropic's `thinking` and `top_k`, and Gemini's `safetySettings`, `seed`, `topK`, penalties and `thinkingConfig` are accepted and ignored, and the model answers with the thinking effort the visitor set in the wallet. The wallet answers chat requests only, so embeddings stay on the site's own provider.

`/docs/guides/existing-sdks` has a full example for each SDK, the settings the wallet passes on, and the error statuses each SDK raises. Each SDK also has its own page under `/docs/guides/sdks/` (`openai`, `anthropic`, `google-gen-ai`, `vercel-ai-sdk`, `langchain`, `llamaindex`) with its install command, structured output, error classes and retry setting.

## Next.js

- Put the provider and every component using the hooks in files that start with `'use client'`.
- `new AiConnect({ siteKey })` built during the server render sends no request and stays in the `checking` state; the provider renders `checking` on the server and in the hydration, then switches to the browser's state. No extra guard is needed.
- `new McpToolSource('/api/mcp')` at module level runs during the server render too. There it keeps the relative address and sends no request, and the browser builds its own source against the page.
- Relay `/api/mcp` to the MCP server when it runs on another host, so the browser only talks to the site's origin. `/docs/guides/mcp-tools` shows the relay route.

## Plain JavaScript and WordPress pages

Without React, load the modules as Web Components with one script tag that carries the site key of step 2 as `data-site-key`, then write the elements where they go. Each element reads the tools from the site's MCP server.

```html
<script src="https://cdn.jsdelivr.net/npm/@tensorpass/aiconnect-elements@0.1/dist/aiconnect-elements.js"
  data-site-key="tpk_..." defer></script>

<aiconnect-chat variant="popup" mcp="/api/mcp"
  system="You recommend books from this site's catalog. Always search the catalog before recommending."
  suggestions='["A calm book for tonight"]'></aiconnect-chat>
<aiconnect-search mcp="/api/mcp" system="You answer questions about this site's catalog."></aiconnect-search>
```

`<aiconnect-chat>` takes `variant` (`inline`, `panel`, `popup` or `page`), and both elements take `system`, `mcp`, `heading`, `intro`, `placeholder`, `suggestions` and `tool-labels` (JSON), `locale`, and `attachments` (alone for every kind, or the policy in JSON). A page that takes attachments serves `aiconnect-pdf.js` and `aiconnect-pcm-worklet.js` beside the elements script. A file the visitor attaches, such as a list someone else wrote, can ask the model for a tool call, as a tool's result can, so a page that takes attachments and has a tool that writes data or spends money needs an approval rule for that tool (step 9). The script is `dist/aiconnect-elements.js` of the npm package `@tensorpass/aiconnect-elements`, served by jsDelivr as above, or hosted with the site's files next to its source map. See `/docs/modules/web-components`.

For an interface of its own, use the client directly: `client.subscribe(listener)` for the state, `client.connect()` to ask the wallet, and `runConversation` from `@tensorpass/aiconnect` to run the tool loop. See `/docs/quickstart/javascript`.

## Rules

- Do not ask the visitor for an API key and do not put one on the server. The wallet holds the visitor's sign ins, and a web account's credential comes from the provider's own sign in.
- On the wallet path, the site sees the answers, the tool calls and the name of the account that answered. On a web account, the site's page also holds the credential, so keep the pages of the chat free of scripts the site does not trust.
- The site key is public. Commit it to the env example or the code freely; it grants no access by itself.
- Keep tool results short and structured (JSON as text): they count against the visitor's plan.
- Do not invent options or methods. Check `/docs/reference/core` and `/docs/reference/react` before using an API you have not seen above.
- The modules and `useAiChat` run AI Connect's guards on every conversation: salted envelopes around the instructions and the tool results, a question guard and an answer guard. Tune them with the `guards` prop, and run the `aiconnect-hardening` skill's pen test before the chat goes public.

## Check it works

1. Start the site on `localhost` and open it in Chrome with AI Wallet and a connected account. The browser's console shows no AI Connect warning about the site key. To check the web sign ins and the free answers, open it in a browser profile without the wallet: a first question gets a free answer with the count left under it, and the connect window shows the install button, Sign in with TensorPass and Sign in with OpenRouter.
2. Open `https://<domain>/.well-known/tensorpass-site.txt` once the site is deployed, or run `dig TXT _tensorpass.<domain> +short`: it holds the line `tensorpass-key=<key>`. When the site is not deployed yet, your last message gives the developer this check with the line, the file's address and the record's name.
3. Open the module, click Connect AI Wallet, and approve the site in the wallet's window.
4. Ask a question: the answer streams from the account the wallet chose for the site, the module names that account, and each tool call shows a row that turns to a check once its result is back.
5. With an AI SDK, check the browser's network panel: no request goes to the SDK's provider, and the wallet's side panel shows the site answering.
6. With a Content-Security-Policy, sign in with OpenRouter and ask a question: the browser's console reports no `connect-src` violation. On an Android phone, Use TensorPass comes back connected from the app.
