import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import type { ConnectionState } from '../connectionState.ts';
import type { HttpFetch } from './openAiCompatibleSession.ts';
import { finishSignIn } from './finishSignIn.ts';
import {
  exchangeFetch, installBrowser, mapStorage, ORIGIN, removeBrowser, source, until,
} from './signInBrowser.testing.ts';
import { SIGN_IN_WAIT_MS, isSignInReturn, keepForRedirect, markWindow, windowMark } from './signInWindow.ts';
import { WebAccountSource } from './webAccountSource.ts';
import { WebAccountStore } from './webAccountStore.ts';

afterEach(removeBrowser);

// The state without TensorPass's free answers, which every page of a site with a site key offers
// (freeAnswers.test.ts covers them).
function withoutFree(state: ConnectionState): ConnectionState {
  if (state.status !== 'noWallet') {
    return state;
  }
  const rest = { ...state };
  delete rest.free;
  return rest;
}

const stateIn = (popup: { location: { href: string } }) => new URL(popup.location.href).searchParams.get('state');

test('TensorPass comes first with a site key, and OpenRouter is offered to every site', () => {
  installBrowser({ href: `${ORIGIN}/books` });
  assert.deepEqual(source().web.ids, ['tensorpass', 'openrouter']);
  const plain = new WebAccountSource({ options: {}, onChange: () => undefined, store: new WebAccountStore(null) });
  assert.deepEqual(plain.ids, ['openrouter']);
});

test('a site with a site key offers the free answers while no account is signed in, and a site without one none',
  () => {
    installBrowser({ href: `${ORIGIN}/books` });
    const state = source().web.state();
    assert.equal(state.status === 'noWallet' && state.free?.session?.model, 'free');
    const plain = new WebAccountSource({ options: {}, onChange: () => undefined, store: new WebAccountStore(null) });
    assert.deepEqual(plain.state(), { status: 'noWallet' });
  });

test('a popup sign in comes back through the callback page and connects the account', async () => {
  const browser = installBrowser({ href: `${ORIGIN}/books?page=2#top` });
  const opener = source();
  await opener.web.signIn('tensorpass');
  assert.deepEqual(opener.changes[0], { status: 'signingIn', account: 'tensorpass' });
  const authorize = new URL(browser.popups[0].location.href);
  assert.equal(authorize.origin, 'https://gateway.test');
  const callback = new URL(authorize.searchParams.get('redirect_uri')!);
  assert.equal(`${callback.origin}${callback.pathname}`, `${ORIGIN}/books`);
  assert.equal(callback.searchParams.get('page'), '2');
  const state = authorize.searchParams.get('state')!;
  assert.equal(callback.searchParams.has('aiconnect_state'), false);

  browser.deliver({ type: 'aiconnect:sign-in', state, code: 'forged' }, 'https://evil.example');
  browser.deliver({ type: 'aiconnect:sign-in', state: 'other', code: 'forged' }, ORIGIN);
  assert.equal(opener.changes.length, 1);

  // The popup loads the site's page at the callback, hands the answer back and closes.
  location.href = `${callback}&code=code-1&state=${state}`;
  assert.equal(source(new WebAccountStore(mapStorage())).web.takeCallback(), 'window');
  assert.equal(browser.closedSelf, 1);
  const connected = await until(opener.changes, 'connected');
  assert.equal(connected.status === 'connected' && connected.account, 'tensorpass');
  assert.equal(connected.status === 'connected' && connected.providerName, 'TensorPass');
  assert.equal(opener.store.read()?.account, 'tensorpass');
});

test('a sign in the visitor declines goes back to the choice with the reason', async () => {
  const browser = installBrowser({ href: `${ORIGIN}/` });
  const opener = source();
  await opener.web.signIn('openrouter');
  const state = new URL(browser.popups[0].location.href).searchParams.get('state')!;
  browser.deliver({ type: 'aiconnect:sign-in', state, error: 'access_denied' }, ORIGIN);
  const back = await until(opener.changes, 'noWallet');
  assert.equal(back.status === 'noWallet' && back.signInFailure?.reason, 'declined');
});

test('cancel closes the popup and ends the sign in; an answer after it is ignored', async () => {
  const browser = installBrowser({ href: `${ORIGIN}/` });
  const opener = source();
  await opener.web.signIn('openrouter');
  opener.web.cancel();
  assert.equal(browser.popups[0].closed, true);
  assert.deepEqual(withoutFree(opener.web.state()), { status: 'noWallet' });
  const state = new URL(browser.popups[0].location.href).searchParams.get('state');
  browser.deliver({ type: 'aiconnect:sign-in', state, code: 'late' }, ORIGIN);
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(opener.store.read(), null);
});

test('a blocked popup signs in through the page itself, which finishes the sign in on its return', async () => {
  const browser = installBrowser({ href: `${ORIGIN}/books`, popups: false });
  const store = new WebAccountStore(mapStorage());
  await source(store).web.signIn('openrouter');
  const authorize = new URL(browser.assigned[0]);
  assert.equal(authorize.origin, 'https://openrouter.ai');
  const callback = authorize.searchParams.get('callback_url')!;
  assert.equal(callback, `${ORIGIN}/books`);

  location.href = `${callback}?code=code-2&state=${authorize.searchParams.get('state')}`;
  const returned = source(store);
  assert.equal(returned.web.takeCallback(), 'redirect');
  assert.equal(location.href, `${ORIGIN}/books`);
  await until(returned.changes, 'connected');
  assert.deepEqual(store.read(), { account: 'openrouter', key: 'sk-or-1' });
  await returned.web.signOut();
  assert.equal(store.read(), null);
  const signedOut = returned.web.state();
  const activeKey = signedOut.status === 'noWallet' ? signedOut.activeKey : undefined;
  assert.equal(activeKey?.account, 'openrouter');
  assert.match(activeKey?.url ?? '', /^https:\/\/openrouter\.ai\/keys\/[\da-f]{64}$/);
});

test('a new sign in clears the key page, and a TensorPass sign out revokes its token with no key page', async () => {
  const browser = installBrowser({ href: `${ORIGIN}/` });
  const calls: string[] = [];
  const fetch: HttpFetch = (url, init) => {
    calls.push(url);
    return exchangeFetch(url, init);
  };
  const store = new WebAccountStore(mapStorage());
  store.save({ account: 'openrouter', key: 'sk-or-1' });
  const page = source(store, fetch);
  await page.web.signOut();
  assert.equal(calls.length, 0);
  assert.equal(page.web.state().status === 'noWallet' && page.web.state().activeKey?.account, 'openrouter');

  await page.web.signIn('tensorpass');
  browser.deliver({ type: 'aiconnect:sign-in', state: stateIn(browser.popups[0]), code: 'code-1' }, ORIGIN);
  await until(page.changes, 'connected');
  await page.web.signOut();
  assert.deepEqual(withoutFree(page.web.state()), { status: 'noWallet' });
  assert.equal(calls.at(-1), 'https://gateway.test/oauth/revoke');
});

test('a TensorPass renewal refused after another tab stored an OpenRouter key keeps that key', async () => {
  const store = new WebAccountStore(mapStorage());
  const key = { account: 'openrouter' as const, key: 'sk-or-9' };
  const gateway: HttpFetch = async (url) => {
    if (url.endsWith('/oauth/token')) {
      // The visitor signed in to OpenRouter in another tab while tpr-1 was on its way, and the gateway refuses it.
      store.save(key);
      return Response.json({ error: 'invalid_grant' }, { status: 400 });
    }
    return Response.json({ error: { message: 'This plan token is not valid.' } }, { status: 401 });
  };
  store.save({ account: 'tensorpass', accessToken: 'tpp-1', refreshToken: 'tpr-1', expiresAt: Date.now() });
  const page = source(store, gateway);
  const state = page.web.state();
  assert.ok(state.status === 'connected');
  await assert.rejects(state.session.chat({ messages: [] }), { status: 401 });
  assert.deepEqual(store.read(), key);
  const after = page.web.state();
  assert.equal(after.status === 'connected' && after.account, 'openrouter');
});

test('a page whose address carries a state this tab never started is no sign in', () => {
  installBrowser({ href: `${ORIGIN}/?code=c&state=stranger` });
  const page = source();
  assert.equal(page.web.takeCallback(), null);
  assert.equal(page.store.read(), null);
});

test('a popup the provider isolated from its opener answers over the channel of its state', async () => {
  const browser = installBrowser({ href: `${ORIGIN}/` });
  const opener = source();
  await opener.web.signIn('openrouter');
  const authorize = new URL(browser.popups[0].location.href);
  const state = authorize.searchParams.get('state')!;
  // OpenRouter's page set a Cross-Origin-Opener-Policy, so the popup comes back without window.opener.
  Object.assign(window, { opener: null });
  location.href = `${authorize.searchParams.get('callback_url')}?code=code-3&state=${state}`;
  assert.equal(source(new WebAccountStore(mapStorage())).web.takeCallback(), 'window');
  await until(opener.changes, 'connected');
  assert.equal(opener.store.read()?.account, 'openrouter');
});

test('a refusal OpenRouter sends back without the state still reaches the waiting page', async () => {
  const browser = installBrowser({ href: `${ORIGIN}/` });
  const opener = source();
  await opener.web.signIn('openrouter');
  location.href = `${ORIGIN}/?error=access_denied`;
  assert.equal(source(new WebAccountStore(mapStorage())).web.takeCallback(), 'window');
  const back = await until(opener.changes, 'noWallet');
  assert.equal(back.status === 'noWallet' && back.signInFailure?.reason, 'declined');
  assert.equal(browser.closedSelf, 1);
});

test('focus back with the popup gone leaves the waiting step, and a late answer still connects', async () => {
  const browser = installBrowser({ href: `${ORIGIN}/` });
  const opener = source();
  await opener.web.signIn('openrouter');
  const state = new URL(browser.popups[0].location.href).searchParams.get('state');
  window.dispatchEvent(new Event('focus'));
  assert.equal(opener.web.state().status, 'signingIn');
  browser.popups[0].closed = true;
  window.dispatchEvent(new Event('focus'));
  assert.deepEqual(withoutFree(opener.web.state()), { status: 'noWallet' });
  browser.deliver({ type: 'aiconnect:sign-in', state, code: 'late-but-real' }, ORIGIN);
  await until(opener.changes, 'connected');
  assert.equal(opener.store.read()?.account, 'openrouter');
});

const CALLBACK = '/aiconnect/callback';

test('a popup that returns to the site\'s callback page hands its answer over and closes there', async () => {
  const browser = installBrowser({ href: `${ORIGIN}/books?page=2` });
  const opener = source(undefined, undefined, CALLBACK);
  await opener.web.signIn('tensorpass');
  const authorize = new URL(browser.popups[0].location.href);
  assert.equal(authorize.searchParams.get('redirect_uri'), `${ORIGIN}${CALLBACK}`);
  Object.assign(window, { opener: null });
  location.href = `${ORIGIN}${CALLBACK}?code=code-4&state=${authorize.searchParams.get('state')}`;
  assert.equal(finishSignIn(), 'window');
  assert.equal(browser.closedSelf, 1);
  await until(opener.changes, 'connected');
  assert.equal(opener.store.read()?.account, 'tensorpass');
});

test('a blocked popup comes back through the callback page to the page it left, which finishes', async () => {
  const browser = installBrowser({ href: `${ORIGIN}/books?page=2`, popups: false });
  const store = new WebAccountStore(mapStorage());
  await source(store, undefined, CALLBACK).web.signIn('openrouter');
  const authorize = new URL(browser.assigned[0]);
  assert.equal(authorize.searchParams.get('callback_url'), `${ORIGIN}${CALLBACK}`);
  // OpenRouter came back with its code alone on 16 November 2026.
  location.href = `${ORIGIN}${CALLBACK}?code=code-5`;
  assert.equal(finishSignIn(), 'redirect');
  const back = new URL(browser.replaced[0]);
  assert.equal(`${back.origin}${back.pathname}${back.searchParams.get('page')}`, `${ORIGIN}/books2`);
  location.href = back.toString();
  const returned = source(store, undefined, CALLBACK);
  assert.equal(returned.web.takeCallback(), 'redirect');
  assert.equal(location.href, `${ORIGIN}/books?page=2`);
  await until(returned.changes, 'connected');
  assert.deepEqual(store.read(), { account: 'openrouter', key: 'sk-or-1' });
});

test('a callback page with no sign in waiting leaves the page alone, and a foreign callback is refused', () => {
  installBrowser({ href: `${ORIGIN}${CALLBACK}?code=stray` });
  assert.equal(finishSignIn(), 'none');
  const web = source(undefined, undefined, 'https://evil.example/callback').web;
  assert.throws(() => web.signIn('openrouter'), /origin/);
});

// A fetch whose first code exchange waits until the test answers it, keeping the signal it was given.
function slowFirstExchange() {
  const first: { answer?: (response: Response) => void; signal?: AbortSignal | null } = {};
  const fetch: HttpFetch = (url, init) => {
    if (!first.answer) {
      first.signal = init.signal;
      return new Promise<Response>((resolve) => {
        first.answer = resolve;
      });
    }
    return exchangeFetch(url, init);
  };
  return { first, fetch };
}

test('a sign in cancelled during its code exchange saves nothing, and the next one connects', async () => {
  const browser = installBrowser({ href: `${ORIGIN}/` });
  const { first, fetch } = slowFirstExchange();
  const opener = source(new WebAccountStore(mapStorage()), fetch);
  await opener.web.signIn('openrouter');
  browser.deliver({ type: 'aiconnect:sign-in', state: stateIn(browser.popups[0]), code: 'code-first' }, ORIGIN);
  await new Promise((resolve) => setTimeout(resolve, 0));

  opener.web.cancel();
  assert.equal(first.signal?.aborted, true);
  await opener.web.signIn('tensorpass');
  first.answer?.(Response.json({ key: 'sk-or-stale' }));
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(opener.store.read(), null);
  assert.deepEqual(opener.web.state(), { status: 'signingIn', account: 'tensorpass' });
  assert.equal(browser.popups[1].closed, false);

  browser.deliver({ type: 'aiconnect:sign-in', state: stateIn(browser.popups[1]), code: 'code-second' }, ORIGIN);
  await until(opener.changes, 'connected');
  assert.equal(opener.store.read()?.account, 'tensorpass');
});

test('a sign out during the code exchange ends the sign in and saves no key', async () => {
  const browser = installBrowser({ href: `${ORIGIN}/` });
  const { first, fetch } = slowFirstExchange();
  const opener = source(new WebAccountStore(mapStorage()), fetch);
  await opener.web.signIn('openrouter');
  browser.deliver({ type: 'aiconnect:sign-in', state: stateIn(browser.popups[0]), code: 'code-1' }, ORIGIN);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(opener.web.state(), { status: 'signingIn', account: 'openrouter' });

  await opener.web.signOut();
  assert.equal(first.signal?.aborted, true);
  assert.deepEqual(withoutFree(opener.web.state()), { status: 'noWallet' });
  first.answer?.(Response.json({ key: 'sk-or-late' }));
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(opener.store.read(), null);
  assert.deepEqual(withoutFree(opener.web.state()), { status: 'noWallet' });
});

test('a sign in started again while the first computes its challenge keeps the new popup open', async () => {
  const browser = installBrowser({ href: `${ORIGIN}/` });
  const opener = source();
  const first = opener.web.signIn('openrouter');
  const second = opener.web.signIn('tensorpass');
  await Promise.all([first, second]);
  assert.equal(browser.popups[0].closed, true);
  const popup = browser.popups[1];
  assert.equal(popup.closed, false);
  assert.equal(new URL(popup.location.href).origin, 'https://gateway.test');

  browser.deliver({ type: 'aiconnect:sign-in', state: stateIn(popup), code: 'code-2' }, ORIGIN);
  await until(opener.changes, 'connected');
  assert.equal(opener.store.read()?.account, 'tensorpass');
});

test('a sign in that cannot start, as on a page without Web Crypto, closes the popup it opened', async () => {
  const browser = installBrowser({ href: 'http://192.168.1.20:4605/' });
  const opener = source();
  // A page served over plain http from another machine has `crypto.getRandomValues` and no `crypto.subtle`.
  const webCrypto = globalThis.crypto;
  const insecure = { getRandomValues: <T extends ArrayBufferView>(bytes: T) => webCrypto.getRandomValues(bytes) };
  Object.defineProperty(globalThis, 'crypto', { value: insecure, configurable: true });
  try {
    await opener.web.signIn('openrouter');
  } finally {
    Object.defineProperty(globalThis, 'crypto', { value: webCrypto, configurable: true });
  }
  const state = opener.web.state();
  assert.equal(state.status === 'noWallet' && state.signInFailure?.reason, 'failed');
  assert.equal(browser.popups[0].closed, true);
});

test('a sign in that expires closes the popup still on the provider\'s page', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const browser = installBrowser({ href: `${ORIGIN}/` });
  const opener = source();
  await opener.web.signIn('openrouter');
  assert.equal(browser.popups[0].closed, false);
  context.mock.timers.tick(SIGN_IN_WAIT_MS);
  const state = opener.web.state();
  assert.equal(state.status === 'noWallet' && state.signInFailure?.reason, 'expired');
  assert.equal(browser.popups[0].closed, true);
});

test('a state-less callback does not intercept a TensorPass sign in, and returns clear the window mark', async () => {
  const browser = installBrowser({ href: `${ORIGIN}/` });
  const opener = source();
  await opener.web.signIn('tensorpass');
  const state = new URL(browser.popups[0].location.href).searchParams.get('state')!;
  assert.equal(windowMark()?.account, 'tensorpass');

  location.href = `${ORIGIN}/?error=access_denied`;
  assert.equal(isSignInReturn(location.href), false);
  assert.equal(source(new WebAccountStore(mapStorage())).web.takeCallback(), null);
  assert.equal(finishSignIn(), 'none');
  assert.equal(opener.web.state().status, 'signingIn');

  location.href = `${ORIGIN}/?code=code-6&state=${state}`;
  assert.equal(isSignInReturn(location.href), true);
  assert.equal(finishSignIn(), 'window');
  assert.equal(localStorage.getItem('aiconnect:sign-in-window'), null);
  await until(opener.changes, 'connected');

  location.href = `${ORIGIN}/?code=PROMO20`;
  assert.equal(source(new WebAccountStore(mapStorage())).web.takeCallback(), null);
  assert.equal(finishSignIn(), 'none');
});

test('leaving the opener page or letting the window mark expire clears it so stray codes do not stick', async () => {
  const browser = installBrowser({ href: `${ORIGIN}/` });
  const opener = source();
  await opener.web.signIn('openrouter');
  assert.ok(localStorage.getItem('aiconnect:sign-in-window'));

  window.dispatchEvent(new Event('pagehide'));
  assert.equal(localStorage.getItem('aiconnect:sign-in-window'), null);
  assert.equal(opener.web.state().status, 'noWallet');
  assert.equal(browser.popups[0].closed, true);

  location.href = `${ORIGIN}/?code=PROMO20`;
  assert.equal(source(new WebAccountStore(mapStorage())).web.takeCallback(), null);

  // An expired or legacy plain-string mark is discarded on read.
  markWindow({ state: 'old-state', account: 'openrouter' }, 1_000);
  assert.equal(windowMark(1_000 + SIGN_IN_WAIT_MS), null);
  assert.equal(localStorage.getItem('aiconnect:sign-in-window'), null);

  localStorage.setItem('aiconnect:sign-in-window', 'legacy-plain-state');
  assert.equal(windowMark(), null);
  assert.equal(localStorage.getItem('aiconnect:sign-in-window'), null);
});

test('a sign in the tab left for OpenRouter more than its wait ago takes no code of a later address', () => {
  installBrowser({ href: `${ORIGIN}/?code=PROMO20` });
  const pending = { account: 'openrouter' as const, state: 's', verifier: 'v', redirectUri: `${ORIGIN}/`,
    returnTo: `${ORIGIN}/` };
  keepForRedirect(pending, Date.now() - SIGN_IN_WAIT_MS - 1);
  assert.equal(isSignInReturn(location.href), false);
  assert.equal(source().web.takeCallback(), null);
  assert.equal(sessionStorage.getItem('aiconnect:sign-in'), null);

  keepForRedirect(pending);
  assert.equal(isSignInReturn(location.href), true);
});

const CATALOG_WAIT = { timeout: 2000 };

test('a connected OpenRouter account reads what its model reads, and takes tool images', CATALOG_WAIT, async () => {
  installBrowser({ href: `${ORIGIN}/books` });
  const store = new WebAccountStore(mapStorage());
  store.save({ account: 'openrouter', key: 'sk-or-1' });
  const asked: string[] = [];
  const catalog: HttpFetch = async (url) => {
    asked.push(url);
    return Response.json({ data: { id: 'openrouter/auto', architecture: { input_modalities: ['text'] } } });
  };
  const { web, changes } = source(store, catalog);
  const first = web.state();
  assert.equal(first.status === 'connected' && first.reads, undefined);
  await until(changes, 'connected');
  const known = web.state();
  assert.deepEqual(known.status === 'connected' && known.reads, { image: false, pdf: false });
  assert.equal(known.status === 'connected' && known.toolImages, true);
  assert.deepEqual(asked, ['https://openrouter.ai/api/v1/models/openrouter/auto/endpoints']);
});

test('a question sent before the catalog answers waits for what the model reads', CATALOG_WAIT, async () => {
  installBrowser({ href: `${ORIGIN}/books` });
  const store = new WebAccountStore(mapStorage());
  store.save({ account: 'openrouter', key: 'sk-or-1' });
  const answers: ((response: Response) => void)[] = [];
  const catalog: HttpFetch = () => new Promise((resolve) => answers.push(resolve));
  const { web } = source(store, catalog);
  assert.equal(web.state().status === 'connected' && web.state().reads, undefined);
  let settled = false;
  const waiting = web.readsSettled().then(() => {
    settled = true;
  });
  await Promise.resolve();
  assert.equal(settled, false);
  assert.equal(answers.length, 1);
  answers[0](Response.json({ data: { architecture: { input_modalities: ['text', 'image'] } } }));
  await waiting;
  const known = web.state();
  assert.deepEqual(known.status === 'connected' && known.reads, { image: true, pdf: false });
  await web.readsSettled();
  assert.equal(answers.length, 1);
});

test('a catalog that fails lets the question go as to a model that does not say, and is asked again', CATALOG_WAIT,
  async () => {
    installBrowser({ href: `${ORIGIN}/books` });
    const store = new WebAccountStore(mapStorage());
    store.save({ account: 'openrouter', key: 'sk-or-1' });
    let asked = 0;
    const catalog: HttpFetch = async () => {
      asked += 1;
      return new Response('{}', { status: 503 });
    };
    const { web } = source(store, catalog);
    await web.readsSettled();
    const unknown = web.state();
    assert.equal(unknown.status === 'connected' && unknown.reads, undefined);
    await web.readsSettled();
    assert.equal(asked, 2);
  });
