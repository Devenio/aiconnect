# @tensorpass/aiconnect-react

The React components and hooks of AI Connect: the connect window, a chat with your site's tools, and the interface modules (side panel, popup, inline chat, search bar, full page). Each visitor answers with their own AI account through the AI Wallet browser extension or the TensorPass app for iPhone and iPad (https://apps.apple.com/app/tensorpass/id6840627315), or signs in with OpenRouter or the TensorPass plan without either. On a site that passes its site key, the modules answer a visitor signed in to nothing with 3 free answers in 24 hours, then invite them to sign in ([free answers](https://github.com/tensorpass/aiconnect#free-answers-need-the-site-key)).

```bash
npm install @tensorpass/aiconnect @tensorpass/aiconnect-react
```

Every site needs its TensorPass site key, which turns on the free answers, Sign in with TensorPass, the listing in Explore and the TensorPass connector for Claude and ChatGPT. `npx @tensorpass/aiconnect site-key <domain>` creates it ([the site key](https://github.com/tensorpass/aiconnect#the-site-key)). A page whose client has no key writes a warning to the browser's console.

Explore, the TensorPass app's list of suggested sites, lists the site once its domain states the key. Publish the line `tensorpass-key=<key>` in `https://<domain>/.well-known/tensorpass-site.txt`, which is `public/.well-known/tensorpass-site.txt` in most stacks, or in a TXT record named `_tensorpass.<domain>`. Until TensorPass finds the line, the key's page at https://plan.tensorpass.app/sites shows the tag Waiting for the domain.

```tsx
import { AiConnect } from '@tensorpass/aiconnect';
import { AiConnectProvider, AiChatPanel } from '@tensorpass/aiconnect-react';
import '@tensorpass/aiconnect-react/styles.css';

const client = new AiConnect({ siteKey: 'tpk_...' });

<AiConnectProvider client={client}>
  <AiChatPanel mcp="/api/mcp" system="You answer questions about this site." credit />
</AiConnectProvider>
```

`credit` draws the TensorPass mark and the line "AI features powered by TensorPass" under the question box, in the page's language, and leaves it out inside the TensorPass app's own browser (`client.walletHost` is `'app'`); a page in Chrome on Android that the app answers over the local connection (`'local'`) keeps it. `footer` adds your own line beside it.

## Conversation parts without a client

`@tensorpass/aiconnect-react/parts` exports the parts the modules draw a conversation with, for a host that renders a conversation in its own React pages, such as the TensorPass app. The host supplies the turns and the callbacks. The parts need no `AiConnect` client and no `AiConnectProvider`.

| Export | What it draws |
| --- | --- |
| `PartsProvider` | The words of the parts and the element they stand in. It takes `locale` (`en`, `fr`, `he`, `ar` or `zh`, English by default), `moduleMessages` with the words you replace, and `className`. |
| `Composer` | The question box with its send and Stop buttons. `onSend` receives the question and its files. |
| `TurnBody` | What a turn shows under its question: the tools as they run, the thinking line, the answer and your result cards. |
| `AnswerText`, `ToolActivityList` | The answer's Markdown and the list of tool calls, which `TurnBody` draws together. |
| `useAttachments`, `DropZone`, `AttachButton`, `AttachmentChip`, `ComposerAttachments`, `QuestionAttachments`, `Lightbox` | The files of a question: the list `Composer` takes as `attachments`, the drop zone, the attach button, the chips and the images at full size. |

`PartsProvider` draws one `div` around its children with the reading direction of the language, so Hebrew and Arabic read right to left. `@tensorpass/aiconnect-react/parts.css` holds the `--aic-*` tokens and the styles of these parts. The entry exports the props of each part and the types `ChatTurn`, `ToolActivity`, `ModuleMessages`, `Locale`, `AttachmentPolicy` and `PreparedAttachment`.

```tsx
import { useRef } from 'react';
import { Composer, PartsProvider, TurnBody } from '@tensorpass/aiconnect-react/parts';
import type { ChatTurn } from '@tensorpass/aiconnect-react/parts';
import '@tensorpass/aiconnect-react/parts.css';

interface HostChatProps {
  turns: ChatTurn[];
  busy: boolean;
  onSend: (question: string) => void;
  onStop: () => void;
}

const sameSiteLink = (href: string) => href.startsWith('/');

export function HostChat({ turns, busy, onSend, onStop }: HostChatProps) {
  const fieldRef = useRef<HTMLTextAreaElement>(null);
  return (
    <PartsProvider locale="en">
      {turns.map((turn, index) => (
        <TurnBody key={index} turn={turn} live={busy && index === turns.length - 1} stopped={false} view={{}}
          linkAllowed={sameSiteLink} attachments={[]} />
      ))}
      <Composer busy={busy} placeholder="Ask a question" onSend={onSend} onStop={onStop} fieldRef={fieldRef} />
    </PartsProvider>
  );
}
```

A file the visitor attaches, such as a list someone else wrote, can ask the model for a tool call, as a tool's result can, so a host that takes files and has a tool that writes data or spends money needs an approval rule for that tool ([tool approval](https://github.com/tensorpass/aiconnect#tool-approval)).

## Requirements and documentation

It needs React 19 or later. Docs: https://tensorpass.app/docs. React quickstart: https://tensorpass.app/docs/quickstart/react. Next.js quickstart: https://tensorpass.app/docs/quickstart/nextjs.

Apache License 2.0. The names AI Connect, AI Wallet and TensorPass and the TensorPass mark are not licensed.
