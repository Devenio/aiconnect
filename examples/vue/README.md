# AI Connect example: a chat in a Vue 3 app

The bookshop of the [Vue quickstart](https://tensorpass.app/docs/quickstart/vue) as an app you can run, with Vue 3, Vite and TypeScript. Visitors connect their own AI and ask for a book. The model searches the shop's catalog through the MCP server that Vite serves at `/api/mcp`, and its answer streams into the page.

## Run it

You need Node.js 22.18 or later. From a fresh clone:

```bash
git clone https://github.com/tensorpass/aiconnect.git
cd aiconnect/examples/vue
npm install
npm run dev
```

1. Open http://localhost:4607 in a browser with AI Wallet and one account connected in it, and choose **Connect your AI**. Without the wallet, choose **Sign in with OpenRouter**.
2. Ask for "A calm book for tonight".

The page shows the tool call, `search_books {"mood":"calm"}`, and then the answer, which names Piranesi or Gilead, the catalog's two calm books.

On the first question, the browser's console logs a 400 and a 405 from `/api/mcp`. Both are part of the connection: the client first asks for a newer revision of MCP than this server speaks, and then for an event stream, which a stateless server does not offer.

`npm test` runs the tests with a scripted model, so they need no account. `npm run build` checks the types and builds the page, and `npm run preview` serves that build with the same MCP server.

## Your site key

The example runs without a site key, and the client says so in the console. With one, a visitor who has no AI account gets TensorPass's free answers and can sign in with TensorPass. Put it in `.env.local`, as [the site key](../../README.md#the-site-key) describes:

```bash
VITE_TENSORPASS_SITE_KEY=tpk_...
```

## Files

| File | What it does |
|---|---|
| `src/aiConnect.ts` | The page's one client, and `useConnection`, its state as a Vue ref |
| `src/useChat.ts` | `useChat`, a conversation: the streamed answer, the tool calls, Stop and the transcript |
| `src/components/ConnectButton.vue` | What the visitor sees in each state of the connection |
| `src/components/BookChat.vue` | The question box and the answer |
| `server/bookshop.ts` | The catalog and its `search_books` tool, served over MCP |
| `vite.config.ts` | Serves the MCP server beside the page |

## Before you publish

- `npm run build` writes the page alone. Serve `/api/mcp` from your own server: `handleMcp` takes the request and the response of Node's `http`, which an Express route has too, before a body parser reads the request. Limit how often one address may call it.
- `runConversation` checks questions and answers only when you give it a guard, where the React modules and the Web Components do it on their own. Pass it one guard for the whole conversation, and show words of your own when it stops one, as [the guards guide](https://tensorpass.app/docs/modules/guards) explains.
