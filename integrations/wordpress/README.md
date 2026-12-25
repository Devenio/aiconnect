# AI Connect for WordPress

A WordPress plugin that adds the AI Connect chat to a site, as the **AI Connect Chat** block and the `[aiconnect_chat]` shortcode, and serves the site's published posts and pages as an MCP server, with the price and stock of each WooCommerce product. The chat answers on each visitor's own AI account through AI Wallet, or, for a visitor without the extension, through an account they sign in to in the chat. The guide for site owners is https://tensorpass.app/docs/quickstart/wordpress.

| Path | Role |
| --- | --- |
| `aiconnect/aiconnect.php` | The plugin's header and its hooks. |
| `aiconnect/includes/class-aiconnect-script.php` | Registers the Web Components script, loaded deferred by the pages that show a chat, and gives the address of the sign in return page. |
| `aiconnect/includes/class-aiconnect-chat.php` | The shortcode and the block's server render, which write the `<aiconnect-chat>` element with the return page as `sign-in-callback`. Every chat keeps its conversation as the visitor moves from page to page, and goes on with it only through the AI account that answered it. |
| `aiconnect/sign-in.html` | The return page of the web sign ins, a static page that loads `aiconnect-callback.js`. The web server serves it without WordPress, at `/wp-content/plugins/aiconnect/sign-in.html`, an address without a query string in both permalink settings. |
| `aiconnect/includes/class-aiconnect-mcp.php` | The MCP server: `search_posts` and `get_post`, over the posts any visitor can read, each read in the loop through the `the_content` and `get_the_excerpt` filters, so a membership or paywall plugin hides from the tools what it hides on the post's page. `search_posts` lists the posts that hold every word of the query first and, when none does, those that hold the most of its words, since WordPress alone finds only a post with all of them. For a text longer than 8,000 characters, a match also gives `passage`, the 400 characters where the query's words appear, and `passage_start`, which the model passes as `start` to read from there. `get_post` gives such a text in parts: each gives the whole length and, until the last, `next_start`, which the model passes as `start` to read on, and a `note` that says so in words, before the part's text. A query holds 400 characters at most, since WP_Query ignores a longer search. The route answers anyone and the plugin keeps no rate limit, since only the host knows which header carries the visitor's address: a site that wants one sets it at the host, such as a Cloudflare rate limiting rule or nginx's `limit_req` on `/wp-json/aiconnect/v1/mcp`. |
| `aiconnect/includes/class-aiconnect-woocommerce.php` | The price and stock of a WooCommerce product, added to its entry in both tools when WooCommerce is active, each only when the product's page shows it to a visitor who is not signed in: `price` in the shop's currency and format, with or without taxes as the shop displays them, or the range of a variable or grouped product's prices; `regular_price` and `sale_price` when the page shows the sale; `currency`, the shop's currency code; `stock_status`, one of `in stock`, `out of stock` and `on backorder`; and `stock_quantity` when the page shows the quantity, as the shop's stock display setting says. A page that shows no price, or a text such as "Log in to see prices", gives no price, sale or currency. The tools' requests carry no REST nonce, so WordPress runs them with no user signed in. |
| `aiconnect/includes/class-aiconnect-settings.php` | Settings, AI Connect: the site's TensorPass site key, written on every chat. Every site needs it: it gives a visitor without AI Wallet 3 free answers in 24 hours and the TensorPass sign in, and lists the site in Explore. Without it, those visitors are offered OpenRouter alone. The Developer ID, the Solana or Bitcoin address of the developer who set the chat up, is written on every chat as `dev-id` and earns that developer a share of the plan payments of the subscribers the site brings. |
| `aiconnect/blocks/chat` | The block's `block.json` and its editor script, a plain script with no build step. |
| `scripts/package.sh` | Copies `aiconnect-elements.js`, the `aiconnect-pdf.js` and `aiconnect-pcm-worklet.js` it loads from its own folder, and `aiconnect-callback.js` from `packages/elements/dist` into `aiconnect/assets` and zips the plugin into `dist/aiconnect.zip`. |
| `scripts/e2e.sh`, `compose.yaml`, `e2e` | The end to end tests on WordPress and MariaDB in Docker, with the built AI Wallet and with WooCommerce. `e2e/members-only.php` is a must use plugin that stands in for a membership plugin, and `e2e/hidden-prices.php` one that stands in for a plugin that hides prices. |

`aiconnect/assets` and `dist` hold build output and are ignored by Git.

## Check the MCP endpoint if the chat cannot read your site

Inspect the `<aiconnect-chat>` element on the page and copy its `mcp` URL. With pretty permalinks it usually ends in
`/wp-json/aiconnect/v1/mcp`. With plain permalinks, the route is in the `rest_route` query parameter.

Opening that URL in a browser sends a GET request. The endpoint returns `405 Method Not Allowed` because it accepts
POST. To check whether the site lists its tools without signing in to an AI account, replace the example URL below
with the full URL you copied:

```bash
curl -i 'https://example.com/index.php?rest_route=/aiconnect/v1/mcp' \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  --data '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

Look for HTTP 200 with `search_posts` and `get_post` under `result.tools` in the JSON response.

- If you get **HTTP 200 with HTML**, copy the full `mcp` URL and try again. With plain permalinks, omitting
  `?rest_route=/aiconnect/v1/mcp` from the example URL can return the homepage.
- If you get **HTTP 404**, check that AI Connect is active under **Plugins** and that the route matches the `mcp` URL.

## Build

Each [GitHub Release](https://github.com/tensorpass/aiconnect/releases) after 0.1.27 carries the built `aiconnect.zip`, which `.github/workflows/publish.yml` packages, so a site owner needs no build.

The build needs Node.js 26 or later and npm, as in the set up section of `CONTRIBUTING.md`. From a fresh checkout, install the workspace first:

```bash
npm ci                                        # at the repository root: installs every workspace
npm run build                                 # at the repository root: the SDK, Web Components included
integrations/wordpress/scripts/package.sh     # writes integrations/wordpress/dist/aiconnect.zip
```

## Test

```bash
integrations/wordpress/scripts/e2e.sh
```

It starts WordPress at http://localhost:5046 with the plugin mounted, publishes a post, a post tagged members, a draft, a page of about 11,000 characters and two pages with the chat, then runs the Playwright tests: the MCP server serves the published posts only, refuses a query longer than 400 characters, gives the post tagged members the text "Members only." that its page shows a visitor gives the long page in two parts, finds the long page by some of the words of a question and gives the passage that answers it, the editor inserts the block with its settings, and a visitor with AI Wallet gets an answer built from the site's posts, with Mistral played by the test. The wallet comes from `../aiwallet/dist`, next to this repository, or from the folder `AIWALLET_DIST` names.

`e2e/signIn.e2e.ts` runs with pretty permalinks, then again with plain ones. A visitor without the wallet clicks Sign in with OpenRouter, the popup opens `https://openrouter.ai/auth` with the return page as `callback_url`, and the test sends the popup to the return page with a made up code. The popup closes and the chat trades the code at OpenRouter's real key exchange with its PKCE verifier; OpenRouter refuses it, and the chat says the sign in did not finish. The same holds when the popup passes through Google's OAuth page, whose Cross-Origin-Opener-Policy cuts it from the chat, and when the return page stays open in a tab.

Last, the script installs WooCommerce 10.7.1 and adds eight products: one in stock, one on sale with 14 in stock, one out of stock, a variable product, a grouped one, one with 2 in stock, and two whose price `e2e/hidden-prices.php` hides, one behind "Log in to see prices" for a visitor who is not signed in and one behind an empty price for everyone. `e2e/woocommerce.e2e.ts` checks that a post gains no field, before WooCommerce is installed and after, and that the tools give each product the price, currency and stock its page shows, once for each stock display setting: the quantity always shown, shown only at or below the low stock threshold, and never shown. Each run keeps its screenshots in `test-results/pretty`, `test-results/plain` and `test-results/woocommerce-<setting>`, which Git ignores. The stack and its volumes are removed when the script ends.

The PHP follows the WordPress coding standards; the editor script and the tests follow the repository's style.
