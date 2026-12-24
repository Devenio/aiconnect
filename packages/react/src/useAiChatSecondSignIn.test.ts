// A second sign in that a signed in visitor opens ends nothing until it goes through (`useSignInEnd`, useAiChat.ts),
// read from `useAiChat` on the stand-ins of React (chatHook.testing.ts). On main at e699fdb, 24 December 2026, the
// state `signingIn` of that sign in counted as the end of the sign in that answered, so the chat of a site's own
// interface started again at once and forgot what the tab kept, even when the visitor cancelled. A sign in that
// replaces the one that answered, a sign out during the second sign in, and a sign out that leaves the page checking
// the wallet still start the chat again. With AI Wallet installed and the site not connected in it, the core's own
// client shows the second sign in too (`sourceState`, client.ts of the core), and a cancelled one leaves the chat.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import type { AiConnect, ChatRequest, ConnectionState, ProviderSession } from '@tensorpass/aiconnect';
import type { UseAiChatOptions } from './useAiChat.ts';
import { bookSession, cells, connect, runCleanups, useAiChat } from './chatHook.testing.ts';
import { AiConnect as CoreAiConnect } from '../../core/src/client.ts';
import type { WalletProvider } from '../../core/src/walletProvider.ts';
import { WEB_ACCOUNT_KEY } from '../../core/src/webAccounts/webAccountStore.ts';

// A page's tab, whose sessionStorage the test reads in the map it returns.
function openTab(t: { after: (cleanup: () => void) => void }): Map<string, string> {
  const values = new Map<string, string>();
  const sessionStorage = {
    get length() {
      return values.size;
    },
    key: (index: number) => [...values.keys()][index] ?? null,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key),
  };
  Object.assign(globalThis, { window: { sessionStorage, addEventListener() {}, removeEventListener() {} } });
  t.after(() => {
    runCleanups();
    Reflect.deleteProperty(globalThis, 'window');
  });
  return values;
}

// Starts a render of the hook from its first cell, as React does once its state changed.
function nextRender(): void {
  runCleanups();
  cells.cursor = 0;
  cells.effects = [];
}

// Renders the hook again and runs the effects of that render.
function useRenderedChat(options: UseAiChatOptions) {
  nextRender();
  const chat = useAiChat(options);
  for (const effect of cells.effects) {
    const cleanup = effect();
    if (typeof cleanup === 'function') {
      cells.cleanups.push(cleanup as () => void);
    }
  }
  return chat;
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const options: UseAiChatOptions = { system: 'You answer about books.' };
const questionsOf = (request: ChatRequest) => request.messages.flatMap(({ role, content }) => (
  role === 'user' ? [content] : []));
const keptSignIns = (tab: Map<string, string>) => [...tab.values()].map(
  (kept) => (JSON.parse(kept) as { signInId?: string }).signInId);

// The state of a page that the sign in `signInId` to OpenRouter connects, answered by `session`. `beside` gives the
// state's `otherSource` when the visitor picked the account over the wallet.
const signedIn = (session: ProviderSession, signInId: string, beside: { otherSource?: 'wallet' } = {}):
  ConnectionState => (
  { status: 'connected', providerName: 'OpenRouter', model: 'm', session, account: 'openrouter', signInId, ...beside });

// The state of a second sign in to TensorPass, which the page shows from the moment the visitor opens it. The core
// shows it beside the wallet too once the visitor picked the account (`sourceState`, client.ts of the core).
const signingIn: ConnectionState = { status: 'signingIn', account: 'tensorpass' };

// Connects the page with `state`. `tell` gives the client's next state to every listener the chat holds, as the web
// account source does as the sign in starts and ends.
function signedInPage(state: ConnectionState) {
  connect(bookSession().session);
  const { client } = cells.context as { client: AiConnect & { state: ConnectionState } };
  const listeners = new Set<(next: ConnectionState) => void>();
  const subscribe = (listener: (next: ConnectionState) => void) => {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  };
  Object.assign(client, { state, settledState: async () => client.state, subscribe });
  const tell = (next: ConnectionState) => [...listeners].forEach((listener) => listener(client.state = next));
  return { tell };
}

for (const { page, beside } of [
  { page: 'a page without the wallet', beside: {} },
  { page: 'a page whose visitor picked the account over the wallet', beside: { otherSource: 'wallet' as const } },
]) {
  test(`on ${page}, a second sign in the visitor cancels leaves the chat of the sign in that answered`, async (t) => {
    const tab = openTab(t);
    const first = bookSession('Noted.', 'Your file is 4411.');
    const { tell } = signedInPage(signedIn(first.session, 'first-visitor', beside));
    useRenderedChat(options);
    await settle();
    await useRenderedChat(options).send('My file number is 4411');
    useRenderedChat(options);
    await settle();
    tell(signingIn);
    assert.equal(useRenderedChat(options).turns.length, 1, 'the chat shows its turn while the sign in runs');
    tell(signedIn(first.session, 'first-visitor', beside));
    assert.equal(useRenderedChat(options).turns.length, 1, 'the cancelled sign in leaves the chat');
    assert.deepEqual(keptSignIns(tab), ['first-visitor'], 'the tab keeps the conversation for its sign in');
    await settle();
    await useRenderedChat(options).send('Which file?');
    assert.deepEqual(questionsOf(first.requests[1]), ['My file number is 4411', 'Which file?']);
  });
}

test('a second sign in that goes through starts the chat again, and the next account receives none of it',
  async (t) => {
    const tab = openTab(t);
    const first = bookSession('Noted.');
    const next = bookSession('Try Piranesi.');
    const { tell } = signedInPage(signedIn(first.session, 'first-visitor'));
    useRenderedChat(options);
    await settle();
    await useRenderedChat(options).send('My file number is 4411');
    useRenderedChat(options);
    await settle();
    tell(signingIn);
    useRenderedChat(options);
    tell(signedIn(next.session, 'next-visitor'));
    assert.deepEqual(useRenderedChat(options).turns, []);
    assert.equal(tab.size, 0);
    await settle();
    await useRenderedChat(options).send('A book?');
    assert.deepEqual(questionsOf(next.requests[0]), ['A book?']);
  });

test('a sign out while a second sign in runs starts the chat again once that sign in stops', async (t) => {
  const tab = openTab(t);
  const first = bookSession('Noted.');
  const { tell } = signedInPage(signedIn(first.session, 'first-visitor'));
  useRenderedChat(options);
  await settle();
  await useRenderedChat(options).send('My file number is 4411');
  useRenderedChat(options);
  await settle();
  tell(signingIn);
  useRenderedChat(options);
  // The visitor signed out in another tab, then closed the window of the sign in this tab runs.
  tell({ status: 'noWallet' });
  assert.deepEqual(useRenderedChat(options).turns, []);
  assert.equal(tab.size, 0);
});

test('a sign out that leaves the page checking the wallet starts the chat again at once', async (t) => {
  const tab = openTab(t);
  const first = bookSession('Noted.');
  const { tell } = signedInPage(signedIn(first.session, 'first-visitor'));
  useRenderedChat(options);
  await settle();
  await useRenderedChat(options).send('My file number is 4411');
  useRenderedChat(options);
  await settle();
  // The state a sign out gives while the wallet has not answered its status check yet (clientWebAccounts.test.ts).
  tell({ status: 'checking' });
  assert.deepEqual(useRenderedChat(options).turns, []);
  assert.equal(tab.size, 0);
});

// A page with AI Wallet installed and the site not connected in it, where an OpenRouter account signed in on an earlier
// visit answers through the core's own client (client.ts of the core). OpenRouter's catalog and chat are played, the
// chat answering each question with the next of `answers`, and the popup of a sign in stays open until the visitor
// cancels it.
async function besideDisconnectedWallet(t: TestContext, ...answers: string[]) {
  const tab = openTab(t);
  const site = new Map([[WEB_ACCOUNT_KEY, JSON.stringify({ account: 'openrouter', key: 'sk-or-1' })]]);
  const localStorage = {
    getItem: (key: string) => site.get(key) ?? null,
    setItem: (key: string, value: string) => void site.set(key, value),
    removeItem: (key: string) => void site.delete(key),
  };
  const events = new EventTarget();
  Object.assign(window, {
    localStorage,
    addEventListener: events.addEventListener.bind(events),
    removeEventListener: events.removeEventListener.bind(events),
    dispatchEvent: events.dispatchEvent.bind(events),
    open: () => ({ close: () => undefined, closed: false, location: { href: '' } }),
  });
  const wallet: WalletProvider = {
    isAIWallet: true, host: 'extension', onLink: () => () => undefined, request: async () => ({ connected: false }),
  };
  const page = {
    location: { href: 'https://shop.example/', origin: 'https://shop.example' },
    localStorage, sessionStorage: window.sessionStorage, aiwallet: wallet,
  };
  for (const [name, value] of Object.entries(page)) {
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  }
  t.after(() => Object.keys(page).forEach((name) => Reflect.deleteProperty(globalThis, name)));
  const requests: { messages: { role: string; content: unknown }[] }[] = [];
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    if (!String(input).endsWith('/chat/completions')) {
      return Response.json({ data: { architecture: { input_modalities: ['text'] } } });
    }
    requests.push(JSON.parse(String(init?.body)) as (typeof requests)[number]);
    const delta = { content: answers[requests.length - 1] ?? 'More' };
    return new Response(`data: ${JSON.stringify({ choices: [{ delta, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`,
      { headers: { 'content-type': 'text/event-stream' } });
  });
  connect(bookSession().session);
  const client = new CoreAiConnect();
  const state = await client.settledState();
  Object.assign(cells.context as object, { client, state });
  return { tab, client, requests };
}

test('with the wallet installed and the site not connected in it, a second sign in the visitor cancels leaves the chat',
  async (t) => {
    const { tab, client, requests } = await besideDisconnectedWallet(t, 'Noted.', 'Your file is 4411.');
    assert.equal(client.state.status === 'connected' && client.state.account, 'openrouter');
    useRenderedChat(options);
    await settle();
    await useRenderedChat(options).send('My file number is 4411');
    useRenderedChat(options);
    await settle();
    // A sign in left waiting keeps its timer, and the test runner with it, so the test ends it while the page is there.
    try {
      await client.signIn('openrouter');
      assert.equal(useRenderedChat(options).turns.length, 1, 'the chat shows its turn while the sign in runs');
      client.cancelSignIn();
      assert.equal(useRenderedChat(options).turns.length, 1, 'the cancelled sign in leaves the chat');
      assert.equal(keptSignIns(tab).length, 1, 'the tab keeps the conversation for its sign in');
      await settle();
      await useRenderedChat(options).send('Which file?');
      assert.deepEqual(requests[1].messages.filter(({ role }) => role === 'user').map(({ content }) => content),
        ['My file number is 4411', 'Which file?']);
    } finally {
      client.cancelSignIn();
    }
  });
