# @tensorpass/aiconnect

The core of AI Connect. Through the AI Wallet browser extension or the TensorPass app for iPhone and iPad (https://apps.apple.com/app/tensorpass/id6840627315), your site's AI features run on the AI account each visitor already pays for. The inference costs your site nothing. A visitor without either can sign in with OpenRouter, or with the TensorPass plan when you pass a site key. With a site key, a visitor signed in to nothing also gets 3 free answers in 24 hours, then the invitation to sign in ([free answers](https://github.com/tensorpass/aiconnect#free-answers-need-the-site-key)).

```bash
npm install @tensorpass/aiconnect
```

Every site needs its TensorPass site key, which turns on the free answers, Sign in with TensorPass, the listing in Explore and the TensorPass connector for Claude and ChatGPT. `npx @tensorpass/aiconnect site-key <domain>` creates it ([the site key](https://github.com/tensorpass/aiconnect#the-site-key)). A page whose client has no key writes a warning to the browser's console.

Explore, the TensorPass app's list of suggested sites, lists the site once its domain states the key. Publish the line `tensorpass-key=<key>` in `https://<domain>/.well-known/tensorpass-site.txt`, which is `public/.well-known/tensorpass-site.txt` in most stacks, or in a TXT record named `_tensorpass.<domain>`. Until TensorPass finds the line, the key's page at https://plan.tensorpass.app/sites shows the tag Waiting for the domain.

```ts
import { AiConnect } from '@tensorpass/aiconnect';

const client = new AiConnect({ siteKey: 'tpk_...' });
```

An admin panel or a back office passes `freeAnswers: false`, since its questions carry the site's own data: the page keeps the sign in, Explore and the connector, without the free answers ([free answers](https://github.com/tensorpass/aiconnect#free-answers-need-the-site-key)).

The package also holds the guards (`@tensorpass/aiconnect/guards`), tool approval with its modes Ask, Auto and Trust (`@tensorpass/aiconnect/approval`), the tools a site reads from its own MCP server (`@tensorpass/aiconnect/mcp`), the approval token a site's server signs and checks (`@tensorpass/aiconnect/approval-token`), the policy, checking and reading of files a visitor attaches (`@tensorpass/aiconnect/attachments`), the sign in return page (`@tensorpass/aiconnect/callback`), the Content-Security-Policy sources of the TensorPass app on an Android phone (`LOCAL_CONNECT_SOURCES` in `@tensorpass/aiconnect/local-connection`, which a Node config imports) and the `aiconnect` command. `npx @tensorpass/aiconnect site-key <domain>` creates a site key from your terminal, and `npx @tensorpass/aiconnect local-sources` prints those sources for a policy written in a server's config file.

Docs: https://tensorpass.app/docs. JavaScript quickstart: https://tensorpass.app/docs/quickstart/javascript.

Apache License 2.0. The names AI Connect, AI Wallet and TensorPass and the TensorPass mark are not licensed.
