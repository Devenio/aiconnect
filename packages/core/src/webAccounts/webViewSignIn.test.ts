// The sign in of a visitor inside an Android app's WebView, which keeps no popup beside the page: the page itself
// goes to the provider and finishes the sign in on its return.

import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { installBrowser, mapStorage, ORIGIN, removeBrowser, source, until } from './signInBrowser.testing.ts';
import { WebAccountStore } from './webAccountStore.ts';

afterEach(removeBrowser);

// Android's WebView opens no window unless its app supports several, which is off by default
// (WebSettings.setSupportMultipleWindows): `window.open` returns the page's own window there, and the WebView
// starts taking the page to about:blank#blocked.
test('a web view that answers window.open with the page\'s own window signs in through the page itself', async () => {
  const browser = installBrowser({ href: `${ORIGIN}/books` });
  let stopped = 0;
  Object.assign(window, { location, open: () => window, stop: () => (stopped += 1) });
  const store = new WebAccountStore(mapStorage());
  await source(store).web.signIn('openrouter');
  // The page leaves for the provider's sign in.
  window.dispatchEvent(new Event('pagehide'));
  assert.equal(browser.assigned.length, 1, 'the page keeps its sign in and goes to the provider itself');
  assert.equal(stopped, 1, 'the navigation the web view began is cancelled');
  const authorize = new URL(browser.assigned[0]);
  assert.equal(authorize.origin, 'https://openrouter.ai');

  location.href = `${authorize.searchParams.get('callback_url')}?code=code-7`;
  const returned = source(store);
  assert.equal(returned.web.takeCallback(), 'redirect');
  assert.equal(location.href, `${ORIGIN}/books`);
  await until(returned.changes, 'connected');
  assert.deepEqual(store.read(), { account: 'openrouter', key: 'sk-or-1' });
});

// Flutter's webview_flutter turns multiple windows on for every WebView it creates, and its onCreateWindow loads
// the new window's first address in the page's own WebView. `window.open` answers a new window there, not the
// page's own, and the sign in that the popup would hold replaces the page instead.
const FLUTTER_WEBVIEW = 'Mozilla/5.0 (Linux; Android 12; DE2118 Build/SKQ1.210216.001; wv) AppleWebKit/537.36 '
  + '(KHTML, like Gecko) Version/4.0 Chrome/159.0.8154.107 Mobile Safari/537.36';

test('an Android web view that opens windows in the page itself signs in through the page itself', async () => {
  const browser = installBrowser({ href: `${ORIGIN}/books` });
  const navigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { value: { userAgent: FLUTTER_WEBVIEW }, configurable: true });
  try {
    const store = new WebAccountStore(mapStorage());
    await source(store).web.signIn('openrouter');
    // The sign in's address replaces the page in the web view, which hides it.
    window.dispatchEvent(new Event('pagehide'));
    assert.equal(browser.popups.length, 0, 'no window is opened for the sign in');
    assert.equal(browser.assigned.length, 1, 'the page keeps its sign in and goes to the provider itself');
    const authorize = new URL(browser.assigned[0]);
    assert.equal(authorize.origin, 'https://openrouter.ai');

    location.href = `${authorize.searchParams.get('callback_url')}?code=code-7`;
    const returned = source(store);
    assert.equal(returned.web.takeCallback(), 'redirect');
    await until(returned.changes, 'connected');
    assert.deepEqual(store.read(), { account: 'openrouter', key: 'sk-or-1' });
  } finally {
    Object.defineProperty(globalThis, 'navigator', navigator!);
  }
});
