// AI Wallet that starts answering beside a web account goes on with the chat of that account, and the tab keeps the
// chat for the wallet (useKeptConversation.ts), read from `useAiChat` on the stand-ins of React (chatHook.testing.ts).
// On main at e699fdb, 24 December 2026, the chat stayed kept for the account's sign in until an answer of the wallet
// ended, so a sign out of the account before the visitor asked the wallet anything stopped the tab keeping the chat
// and forgot what it kept: a reload lost the chat that the page still showed. A sign out of the account the visitor
// picked back over the wallet still starts the chat again.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AiConnect, ChatRequest, ConnectionState, ProviderSession } from '@tensorpass/aiconnect';
import { forgetEndedSignIns } from './savedConversation.ts';
import type { ChatTurn, UseAiChatOptions } from './useAiChat.ts';
import { bookSession, cells, connect, runCleanups, useAiChat } from './chatHook.testing.ts';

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

// What the tab keeps for the chat: the account each conversation is kept for, null for the wallet, and its questions.
const keptChats = (tab: Map<string, string>) => [...tab.values()].map((text) => {
  const kept = JSON.parse(text) as { account: string | null; turns: ChatTurn[] };
  return { account: kept.account, questions: kept.turns.map(({ question }) => question) };
});

// The states of a page whose visitor signed in to OpenRouter, then connected AI Wallet beside it, which `wallet`
// answers: the account alone, the wallet beside it, the account the visitor picked back over the wallet, and the
// wallet alone once the visitor signed out of the account.
function walletBeside(account: ProviderSession, wallet: ProviderSession) {
  const signedIn: ConnectionState = { status: 'connected', providerName: 'OpenRouter', model: 'm', session: account,
    account: 'openrouter', signInId: 'first-visitor' };
  const alone: ConnectionState = { status: 'connected', providerName: 'Claude', model: 'm', session: wallet };
  return { signedIn, beside: { ...alone, otherSource: 'openrouter' } as ConnectionState,
    picked: { ...signedIn, otherSource: 'wallet' } as ConnectionState, alone };
}

// Connects the page with `state`. `tell` gives the client's next state to every listener the chat holds and to the
// conversations that `AiConnectProvider` forgets as it sees the state (AiConnectProvider.tsx), as the client does
// after a pick or a sign out in the account menu.
function signedInPage(state: ConnectionState) {
  connect(bookSession().session);
  const { client } = cells.context as { client: AiConnect & { state: ConnectionState } };
  const listeners = new Set<(next: ConnectionState) => void>();
  const subscribe = (listener: (next: ConnectionState) => void) => {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  };
  Object.assign(client, { state, settledState: async () => client.state, subscribe });
  const tell = (next: ConnectionState) => {
    forgetEndedSignIns(client.state = next, ['openrouter']);
    [...listeners].forEach((listener) => listener(next));
  };
  return { tell };
}

test('a sign out of the account beside the wallet before the wallet answered leaves the chat kept for the wallet',
  async (t) => {
    const tab = openTab(t);
    const account = bookSession('Try Piranesi.');
    const wallet = bookSession('Try Circe.');
    const { signedIn, beside, alone } = walletBeside(account.session, wallet.session);
    const { tell } = signedInPage(signedIn);
    useRenderedChat(options);
    await settle();
    await useRenderedChat(options).send('A calm book?');
    useRenderedChat(options);
    await settle();
    tell(beside);
    tell(alone);
    assert.deepEqual(keptChats(tab), [{ account: null, questions: ['A calm book?'] }],
      'a reload right after the sign out takes the chat back');
    const chat = useRenderedChat(options);
    assert.equal(chat.turns.length, 1, 'the chat stays on the page');
    await settle();
    await chat.send('Another one?');
    useRenderedChat(options);
    await settle();
    assert.deepEqual(questionsOf(wallet.requests[0]), ['A calm book?', 'Another one?']);
    assert.deepEqual(keptChats(tab), [{ account: null, questions: ['A calm book?', 'Another one?'] }]);
  });

test('a sign out of the account the visitor picked back over the wallet still starts the chat again', async (t) => {
  const tab = openTab(t);
  const account = bookSession('Noted.');
  const wallet = bookSession('Try Circe.');
  const { signedIn, beside, picked, alone } = walletBeside(account.session, wallet.session);
  const { tell } = signedInPage(signedIn);
  useRenderedChat(options);
  await settle();
  await useRenderedChat(options).send('My file number is 4411');
  useRenderedChat(options);
  await settle();
  tell(beside);
  tell(picked);
  assert.deepEqual(keptChats(tab), [{ account: 'openrouter', questions: ['My file number is 4411'] }]);
  tell(alone);
  assert.deepEqual(useRenderedChat(options).turns, []);
  assert.equal(tab.size, 0);
  await settle();
  await useRenderedChat(options).send('A book?');
  assert.deepEqual(questionsOf(wallet.requests[0]), ['A book?']);
});
