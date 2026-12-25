# AI Connect example: a chat on a plain HTML page

[![Open in StackBlitz](https://developer.stackblitz.com/img/open_in_stackblitz.svg)](https://stackblitz.com/github/tensorpass/aiconnect/tree/main/examples/web-components?file=index.html)

A bookshop page with no build step. One script tag from jsDelivr adds `<aiconnect-chat>`. The chat queries the shop's catalog through the MCP server that `server.mjs` runs at `/api/mcp`. Each answer runs on the visitor's own AI account.

## Run it

On StackBlitz, the project installs and starts by itself. AI Wallet works on top level pages, so open the preview in its own tab with the arrow at the top right of the preview, then connect your AI from the chat. Inside the editor's preview, the chat shows the OpenRouter sign in.

On your computer:

```bash
npm install
npm start
```

The page is at http://localhost:7107.

## An app finds the tools

An app that opens the page, such as the TensorPass app, finds the shop's tools with nothing to set up. The page links its
MCP Server Card at `/mcp/server-card` with `<link rel="mcp">`, and the AI Catalog at `/.well-known/ai-catalog.json`
lists the same card. The card gives the full address of `/api/mcp`, made from the `Host` and `X-Forwarded-Proto` headers
of the request, so a proxy in front of the server sets both.

## A chat on another site

A site built in GoHighLevel, Webflow, Wix, Squarespace or Framer takes the script tag and `<aiconnect-chat>` as
pasted code, and has no way to serve `/api/mcp` on its own domain. Run this server where you can, and point the
chat at it with `mcp="https://tools.example.com/api/mcp"`. Name the site so the browser may read the tools:

```bash
ALLOWED_ORIGIN=https://mysite.example npm start
```

`ALLOWED_ORIGIN` takes several sites separated by commas, or `*` for any site. A preflight from an allowed site
gets 204 with that site in `Access-Control-Allow-Origin`, the method POST, the request headers the preflight
names, `Access-Control-Max-Age: 600`, and `mcp-session-id` exposed. The client of the MCP revision of 28 July
2026 sends `mcp-method` and `mcp-name`, and an `Mcp-Param` header for each argument a tool marks, so the server
allows the headers each preflight names. A request from any other origin gets 403, as the
MCP specification asks. The page the server serves itself needs no allow list.

## Another language

`locale` gives the chat its copy and its direction. An Arabic page sets the language and the direction on its root,
and `locale="ar"` on the chat:

```html
<html lang="ar" dir="rtl">
  …
  <aiconnect-chat locale="ar" variant="inline" mcp="/api/mcp" heading="مساعد المكتبة" credit
    system="تقترح كتبًا من فهرس هذا الموقع. ابحث في الفهرس قبل كل اقتراح. أجب بلغة الزائر."
    suggestions='["كتاب هادئ لهذه الليلة", "مغامرة في أقل من 320 صفحة"]'
    tool-labels='{"search_books": "البحث في الفهرس"}'></aiconnect-chat>
</html>
```

The model picks `mood` among the words of the catalog's enum, so a catalog in Arabic lists its moods in Arabic, spelled
as its books carry them. A mood written another way, such as the colloquial هادي for هادئ, finds no book. Leave
`letter-spacing` off an Arabic heading, such as the `-0.02em` of this page's `h1`, since Arabic letters join within a
word and added spacing pulls them apart.

## Files

| File | What it does |
|---|---|
| `index.html` | The page, the script tag and the chat element with its system prompt, suggestions and tool labels |
| `server.mjs` | Serves the page and the Streamable HTTP MCP server at `/api/mcp` |
| `catalog.mjs` | The five books and the `search_books` tool |
| `discovery.mjs` | The Server Card and the AI Catalog, tested in `discovery.test.mjs` |
| `cors.mjs` | The answers to a browser on another origin, tested in `cors.test.mjs` |

The [Web Components guide](https://tensorpass.app/docs/modules/web-components) lists every attribute of the chat.
