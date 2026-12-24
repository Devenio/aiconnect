// The sign in a web account's state names (webAccountSource.ts): an id each sign in draws, which the token renewals of
// that sign in keep, and which a page the browser gives back from its back/forward cache reads again, since the pages
// after it in the tab may have signed out and in meanwhile. The chat session of a sign in sends nothing once that sign
// in ended: on main at 9d8e164, 23 December 2026, a run of the last visitor's conversation still going went on with
// the next visitor's credential, which the session read from the store at each request.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ConnectionState } from '../connectionState.ts';
import type { ChatRequest } from '../types.ts';
import { WalletRequestError } from '../walletProvider.ts';
import type { HttpFetch } from './openAiCompatibleSession.ts';
import { WebAccountSource } from './webAccountSource.ts';
import { WebAccountStore } from './webAccountStore.ts';
import type { KeyValueStorage } from './webAccountStore.ts';

function mapStorage(): KeyValueStorage {
  const values = new Map<string, string>();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => void values.set(key, value),
    removeItem: (key) => void values.delete(key),
  };
}

const noGateway: HttpFetch = async () => Response.json({ error: 'unexpected' }, { status: 500 });

function source(store: WebAccountStore, fetch = noGateway) {
  const changes: ConnectionState[] = [];
  const web: WebAccountSource = new WebAccountSource({
    options: { siteKey: 'tpk_site', planGateway: 'https://gateway.test' },
    onChange: () => changes.push(web.state()),
    store,
    fetch,
  });
  return { web, changes };
}

// The state's sign in, or null for a state that names none.
const signInOf = (state: ConnectionState) => (state.status === 'connected' ? state.signInId ?? null : null);

test('the connected state names the sign in, which a TensorPass renewal keeps and the next sign in replaces',
  async () => {
    const store = new WebAccountStore(mapStorage());
    const gateway: HttpFetch = async (url) => (url.endsWith('/oauth/token')
      ? Response.json({ access_token: 'tpp-2', refresh_token: 'tpr-2', expires_in: 900 })
      : new Response('data: {"choices":[{"delta":{"content":"Hi."},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
        { headers: { 'content-type': 'text/event-stream' } }));
    store.save({ account: 'tensorpass', accessToken: 'tpp-1', refreshToken: 'tpr-1', expiresAt: Date.now() });
    const page = source(store, gateway);
    const first = page.web.state();
    assert.match(signInOf(first) ?? '', /^[\w-]{22}$/);
    assert.ok(first.status === 'connected');
    await first.session.chat({ messages: [{ role: 'user', content: 'Hi?' }] });
    assert.equal(store.read()?.account === 'tensorpass' && store.read()?.refreshToken, 'tpr-2', 'renewed');
    assert.equal(signInOf(page.web.state()), signInOf(first));
    await page.web.signOut();
    store.save({ account: 'tensorpass', accessToken: 'tpp-3', refreshToken: 'tpr-3', expiresAt: Date.now() + 1e6 });
    assert.notEqual(signInOf(page.web.state()), signInOf(first));
  });

test('a page the browser gives back from its back/forward cache reads its sign in again', () => {
  const page = new EventTarget();
  Object.assign(globalThis, { addEventListener: page.addEventListener.bind(page) });
  try {
    const store = new WebAccountStore(mapStorage());
    store.save({ account: 'tensorpass', accessToken: 'tpp-1', refreshToken: 'tpr-1', expiresAt: Date.now() + 1e6 });
    const { web, changes } = source(store);
    const left = signInOf(web.state());
    // While the page waited in the cache, a later page of the tab signed out and the next visitor signed in.
    store.forget();
    store.save({ account: 'tensorpass', accessToken: 'tpp-9', refreshToken: 'tpr-9', expiresAt: Date.now() + 1e6 });
    page.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: false }));
    assert.equal(changes.length, 0, 'a page that loads reads its state as it starts');
    page.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));
    assert.equal(changes.length, 1);
    assert.notEqual(signInOf(changes[0]), left);
  } finally {
    Reflect.deleteProperty(globalThis, 'addEventListener');
  }
});

const ANSWER = 'data: {"choices":[{"delta":{"content":"Hi."},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n';
const QUESTION: ChatRequest = { messages: [{ role: 'user', content: 'My file number is 4411' }] };
const signedOut = (error: unknown) => error instanceof WalletRequestError && error.code === 'account_signed_out';

// A gateway that answers every chat and keeps the credential each one carried.
function recordingGateway(renewal: () => Response = () => Response.json({}, { status: 500 })) {
  const carried: string[] = [];
  const fetch: HttpFetch = async (url, init) => {
    if (url.endsWith('/oauth/token')) {
      return renewal();
    }
    carried.push(new Headers(init.headers).get('authorization') ?? '(none)');
    return new Response(ANSWER, { headers: { 'content-type': 'text/event-stream' } });
  };
  return { fetch, carried };
}

const tokens = (name: string, expiresAt = Date.now() + 1e6) => (
  { account: 'tensorpass' as const, accessToken: `tpp-${name}`, refreshToken: `tpr-${name}`, expiresAt });

test('the chat session of a sign in sends nothing once another sign in replaced it or the visitor signed out',
  async () => {
    const store = new WebAccountStore(mapStorage());
    const gateway = recordingGateway();
    store.save(tokens('a'));
    const page = source(store, gateway.fetch);
    const first = page.web.state();
    assert.ok(first.status === 'connected');
    await first.session.chat(QUESTION);
    // Another tab signs the visitor out and the next visitor in, while a run of this page still goes on.
    store.forget();
    store.save(tokens('b'));
    await assert.rejects(first.session.chat(QUESTION), signedOut);
    const next = page.web.state();
    assert.ok(next.status === 'connected' && next.session !== first.session);
    await next.session.chat({ messages: [{ role: 'user', content: 'A book?' }] });
    store.forget();
    await assert.rejects(next.session.chat(QUESTION), signedOut);
    assert.deepEqual(gateway.carried, ['Bearer tpp-a', 'Bearer tpp-b']);
  });

test('a renewal during which another sign in replaced the one it renews sends the chat nothing', async () => {
  const store = new WebAccountStore(mapStorage());
  const gateway = recordingGateway(() => {
    store.save(tokens('b'));
    return Response.json({ access_token: 'tpp-a2', refresh_token: 'tpr-a2', expires_in: 900 });
  });
  store.save(tokens('a', Date.now()));
  const state = source(store, gateway.fetch).web.state();
  assert.ok(state.status === 'connected');
  await assert.rejects(state.session.chat(QUESTION), signedOut);
  assert.deepEqual(gateway.carried, []);
  assert.equal(store.read()?.account === 'tensorpass' && store.read()?.accessToken, 'tpp-b');
});
