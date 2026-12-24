// The sign in a kept conversation belongs to (savedConversation.ts): the record keeps the id of the web sign in that
// answered it, a page takes back only its own sign in's, and a sign in that ended leaves none of its conversations in
// the tab, whatever chat the page that sees it end shows.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ConnectionState, ProviderSession, WebAccountId } from '@tensorpass/aiconnect';
import {
  belongsTo, conversationKey, forgetEndedSignIns, readConversation, writeConversation,
} from './savedConversation.ts';
import type { SavedConversation } from './savedConversation.ts';

// A tab storage in memory, whose writes a test reads in `values`.
function mapStorage(): Storage & { values: Map<string, string> } {
  const values = new Map<string, string>();
  return {
    values,
    get length() {
      return values.size;
    },
    key: (index: number) => [...values.keys()][index] ?? null,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key),
    clear: () => values.clear(),
  };
}

const answerer = (account: WebAccountId | null, signInId: string | null = null, free = false) => (
  { account, signInId, free });

// A conversation of one exchange, in which the first visitor gave a file number.
const conversation = (fields: Partial<SavedConversation>): SavedConversation => ({
  turns: [{ question: 'My file number is 4411', answer: 'Noted.', tools: [] }],
  exchanges: [[{ role: 'user', content: 'My file number is 4411' }, { role: 'assistant', content: 'Noted.' }]],
  open: false,
  account: 'openrouter',
  ...fields,
});

const session: ProviderSession = { providerId: 'openrouter', model: 'm', chat: async () => ({
  message: { role: 'assistant', content: '' }, finishReason: 'stop', model: 'm' }) };

// The state of a page that a web account answers under `signInId`.
const signedIn = (account: WebAccountId, signInId: string): ConnectionState => (
  { status: 'connected', providerName: 'OpenRouter', session, account, signInId });

test('a conversation goes on with the sign in that kept it alone, and one kept with no sign in goes on with none',
  () => {
    const kept = conversation({ signInId: 'first-visitor' });
    assert.equal(belongsTo(kept, answerer('openrouter', 'first-visitor')), true);
    assert.equal(belongsTo(kept, answerer('openrouter', 'next-visitor')), false, 'another sign in to OpenRouter');
    assert.equal(belongsTo(conversation({}), answerer('openrouter', 'next-visitor')), false,
      'a record kept before records named their sign in');
    assert.equal(belongsTo(conversation({ account: null }), answerer(null)), true, 'the wallet has no sign in');
    assert.equal(belongsTo({ ...kept, turns: [], exchanges: [] }, answerer('openrouter', 'next-visitor')), true,
      'an empty conversation goes on with any');
  });

test('a record keeps the sign in it was kept for, and reads it back', () => {
  const storage = mapStorage();
  const key = conversationKey({ variant: 'inline', system: 'You answer about books.' });
  writeConversation(key, conversation({ signInId: 'first-visitor' }), storage);
  assert.equal((JSON.parse(storage.values.get(key)!) as SavedConversation).signInId, 'first-visitor');
  assert.equal(readConversation(key, storage)?.signInId, 'first-visitor');
  storage.values.set(key, storage.values.get(key)!.replace('"first-visitor"', '7'));
  assert.equal(readConversation(key, storage), null, 'a sign in that is no text does not read back');
});

// The tab of the report: an inline chat and a popup of the first visitor's sign in, the wallet's chat, the free
// answers' chat, a chat kept before records named their sign in, and the next visitor's chat.
function keptTab() {
  const storage = mapStorage();
  const keys = {
    inline: conversationKey({ variant: 'inline', system: 'Books' }),
    popup: conversationKey({ variant: 'popup', system: 'Books' }),
    wallet: conversationKey({ variant: 'panel', system: 'Books' }),
    free: conversationKey({ variant: 'page', system: 'Books' }),
    older: conversationKey({ variant: 'hook', system: 'Books' }),
    next: conversationKey({ variant: 'inline', system: 'Returns' }),
    plan: conversationKey({ variant: 'popup', system: 'Returns' }),
  };
  writeConversation(keys.inline, conversation({ signInId: 'first-visitor' }), storage);
  writeConversation(keys.popup, conversation({ signInId: 'first-visitor' }), storage);
  writeConversation(keys.wallet, conversation({ account: null }), storage);
  writeConversation(keys.free, conversation({ account: 'tensorpass', free: true }), storage);
  writeConversation(keys.older, conversation({}), storage);
  writeConversation(keys.next, conversation({ signInId: 'next-visitor' }), storage);
  writeConversation(keys.plan, conversation({ account: 'tensorpass', signInId: 'plan-visitor' }), storage);
  storage.setItem('aiconnect:web-account', '{"account":"openrouter"}');
  return { storage, keys };
}

test('a sign out forgets every conversation the tab kept for web accounts, and keeps the wallet\'s and the free '
  + 'answers\'', () => {
  for (const state of [{ status: 'noWallet' }, { status: 'disconnected' }, { status: 'error', message: 'Refused' },
    { status: 'connected', providerName: 'Claude', session }] as ConnectionState[]) {
    const { storage, keys } = keptTab();
    forgetEndedSignIns(state, ['tensorpass', 'openrouter'], storage);
    assert.deepEqual([...storage.values.keys()], [keys.wallet, keys.free, 'aiconnect:web-account'], state.status);
  }
});

test('another sign in forgets every conversation the tab kept for the one before, of any account', () => {
  const { storage, keys } = keptTab();
  forgetEndedSignIns(signedIn('openrouter', 'next-visitor'), ['tensorpass', 'openrouter'], storage);
  assert.deepEqual([...storage.values.keys()], [keys.wallet, keys.free, keys.next, 'aiconnect:web-account']);
});

test('a state that does not tell the sign in forgets nothing, and a page forgets only the accounts it offers', () => {
  const states: ConnectionState[] = [{ status: 'checking' }, { status: 'connecting' },
    { status: 'signingIn', account: 'openrouter' },
    { status: 'connected', providerName: 'Claude', session, otherSource: 'openrouter' }];
  for (const state of states) {
    const { storage } = keptTab();
    forgetEndedSignIns(state, ['tensorpass', 'openrouter'], storage);
    assert.equal(storage.values.size, 8, state.status);
  }
  const { storage, keys } = keptTab();
  forgetEndedSignIns({ status: 'noWallet' }, ['openrouter'], storage);
  assert.deepEqual([...storage.values.keys()], [keys.wallet, keys.free, keys.plan, 'aiconnect:web-account'],
    'a page without the site key never sees a TensorPass sign in');
});

test('a sign in that ends drops the tasks the tab kept for the calls of its conversations', () => {
  const storage = mapStorage();
  const key = conversationKey({ variant: 'inline', system: 'Books' });
  const wallet = conversationKey({ variant: 'panel', system: 'Books' });
  writeConversation(key, conversation({ signInId: 'first-visitor', conversationId: 'first-visitor-chat' }), storage);
  writeConversation(wallet, conversation({ account: null, conversationId: 'wallet-chat' }), storage);
  // What `McpToolSource` keeps for a task the server runs a call as (mcpTasks/taskRecord.ts of the core).
  storage.setItem('aiconnect:task:first-visitor-chat:https://shop.example/mcp:call_0', 'task-1');
  storage.setItem('aiconnect:task:wallet-chat:https://shop.example/mcp:call_0', 'task-2');
  forgetEndedSignIns(signedIn('openrouter', 'next-visitor'), ['tensorpass', 'openrouter'], storage);
  assert.deepEqual([...storage.values.keys()], [wallet, 'aiconnect:task:wallet-chat:https://shop.example/mcp:call_0']);
});
