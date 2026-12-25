# @tensorpass/aiconnect-elements

The AI Connect interface modules as custom elements, for a page without React, such as a WordPress page. One script holds React, the modules and their styles; the page writes `<aiconnect-chat>` or `<aiconnect-search>` where the module goes. An element whose `site-key` holds the site's TensorPass key answers a visitor signed in to nothing with 3 free answers in 24 hours, then invites them to sign in ([free answers](https://github.com/tensorpass/aiconnect#free-answers-need-the-site-key)).

```html
<script src="https://cdn.jsdelivr.net/npm/@tensorpass/aiconnect-elements@0.1/dist/aiconnect-elements.js"
  data-site-key="tpk_..." defer></script>
<aiconnect-chat variant="popup" mcp="/api/mcp" credit></aiconnect-chat>
```

Every site needs its TensorPass site key, which turns on the free answers, Sign in with TensorPass, the listing in Explore and the TensorPass connector for Claude and ChatGPT. `npx @tensorpass/aiconnect site-key <domain>` creates it ([the site key](https://github.com/tensorpass/aiconnect#the-site-key)). A page without the key writes a warning to the browser's console.

Explore, the TensorPass app's list of suggested sites, lists the site once its domain states the key. Publish the line `tensorpass-key=<key>` in `https://<domain>/.well-known/tensorpass-site.txt`, which is `public/.well-known/tensorpass-site.txt` in most stacks, or in a TXT record named `_tensorpass.<domain>`. Until TensorPass finds the line, the key's page at https://plan.tensorpass.app/sites shows the tag Waiting for the domain.

On an admin panel or a back office, add `data-free-answers="false"` to the script tag, or `free-answers="false"` to the element: its questions carry the site's own data, and the page keeps the sign in, Explore and the connector without the free answers.

`@0.1` loads the latest 0.1 release from jsDelivr. Pin a full version, such as `@0.1.27`, to keep one release.

The `credit` attribute draws the TensorPass credit under the question box, left out inside the TensorPass app's own browser and kept in Chrome on Android when the app answers the page over the local connection; `credit='{"href": "https://example.com/ai"}'` points its link at your own page. `credit="true"` and `attachments="true"`, which Astro writes for the attribute alone, read as the attribute alone, and `false` as no attribute. A child with `slot="footer"` adds your own line beside it.

`dist/aiconnect-loader.js`, under 10 KB and about 4 KB with gzip, loads the script only when the visitor reaches for a chat. `dist/aiconnect-callback.js` is the sign in return page's script.

Docs: https://tensorpass.app/docs/modules/web-components.

Apache License 2.0. The names AI Connect, AI Wallet and TensorPass and the TensorPass mark are not licensed.
