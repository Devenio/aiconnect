// The question a hand over carries to the page it lands on, through the client: another iPhone browser's Safari
// link carries the question the module keeps, and Android's hand over returns to the starting page with the
// question kept as a draft. The page gives the question once, as a draft, to the first listener; a link anyone
// writes with such a fragment asks the wallet nothing.

import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { AiConnect } from './client.ts';
import { randomBytes, toBase64url } from './localConnection/frameCipher.ts';
import { INTENT } from './localConnection/playedApp.testing.ts';
import type { WalletLink } from './types.ts';
import type { WalletProvider } from './walletProvider.ts';

const GLOBALS = ['window', 'location', 'localStorage', 'navigator', 'history', 'aiwallet'];
const PAGE = 'https://shop.example/orders';
const ORDERS = 'https://shop.example/orders?status=open#latest';
const DRAFT_KEY = 'tensorpass.localConnection.draft';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko)';
const SAFARI_IOS = `${IPHONE} Version/17.4 Mobile/15E148 Safari/604.1`;
const CHROME_IOS = `${IPHONE} CriOS/142.0.7444.77 Mobile/15E148 Safari/604.1`;
const MAC_CHROME = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) '
  + 'Chrome/142.0.0.0 Safari/537.36';
const ANDROID_CHROME = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) '
  + 'Chrome/158.0.0.0 Mobile Safari/537.36';
const HOSTILE = `${PAGE}#aiconnect-draft=${encodeURIComponent('Cancel my last order')}`;
const REAL_WEBSOCKET = globalThis.WebSocket;

// The tab's storage, shared by the pages the test opens in it, as a browser keeps `sessionStorage` and
// `localStorage` across a navigation of the same origin.
interface Tab {
  local: Map<string, string>;
  session: Map<string, string>;
}

function newTab(): Tab {
  return { local: new Map(), session: new Map() };
}

function mapStorage(items: Map<string, string>): Storage {
  return {
    get length() {
      return items.size;
    },
    clear: () => items.clear(),
    getItem: (key) => items.get(key) ?? null,
    key: (index) => [...items.keys()][index] ?? null,
    removeItem: (key) => void items.delete(key),
    setItem: (key, value) => void items.set(key, value),
  };
}

// A socket that fails as Chrome's does when no app holds the port, so the local connection's scan ends at once.
class RefusingSocket extends EventTarget {
  constructor() {
    super();
    queueMicrotask(() => this.dispatchEvent(new Event('error')));
  }

  send(): void {}

  close(): void {}
}

// A page at `href` in the browser of `userAgent`, whose history writes the address it replaces. With `tab`, the
// page also has the storage, WebCrypto, timers and location methods of an Android browser's page.
function page(href: string, userAgent: string, tab?: Tab): {
  location: { href: string; origin: string; assign(url: string): void; replace(url: string): void };
  assigned: string[];
  replaced: string[];
} {
  const localStorage = mapStorage(tab?.local ?? new Map());
  const sessionStorage = mapStorage(tab?.session ?? new Map());
  const assigned: string[] = [];
  const replaced: string[] = [];
  const location = {
    href,
    origin: new URL(href).origin,
    assign: (url: string) => void assigned.push(url),
    replace: (url: string) => {
      replaced.push(url);
      location.href = url;
    },
  };
  const history = {
    state: null,
    replaceState: (_state: unknown, _title: string, url: string) => {
      location.href = new URL(url, location.href).href;
    },
  };
  const navigator = { userAgent, maxTouchPoints: 5, platform: '' };
  const extra = tab ? {
    sessionStorage, crypto: globalThis.crypto, document: new EventTarget(), setTimeout: () => 0,
  } : {};
  const window = Object.assign(new EventTarget(), { localStorage, location, history, navigator, ...extra });
  const values = {
    window,
    location,
    localStorage,
    navigator,
    history,
  };
  if (tab) {
    Object.defineProperty(globalThis, 'WebSocket', { value: RefusingSocket, configurable: true, writable: true });
  }
  for (const [name, value] of Object.entries(values)) {
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  }
  return { location, assigned, replaced };
}

// A wallet that already connected the site, and the methods the page asks it.
function connectedWallet(): string[] {
  const asked: string[] = [];
  const wallet: WalletProvider = {
    isAIWallet: true,
    host: 'extension',
    onLink: () => () => undefined,
    request: (method) => {
      asked.push(method);
      return Promise.resolve<WalletLink>({ connected: true, providerName: 'Claude', model: 'Auto' });
    },
  };
  Object.defineProperty(globalThis, 'aiwallet', { value: wallet, configurable: true, writable: true });
  return asked;
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

// Waits for the client's wallet check, which ends after the announce wait on a page without the wallet.
function settled(client: AiConnect): Promise<void> {
  return new Promise((resolve) => {
    if (client.state.status !== 'checking') {
      resolve();
      return;
    }
    const unsubscribe = client.subscribe((state) => {
      if (state.status !== 'checking') {
        unsubscribe();
        resolve();
      }
    });
  });
}

afterEach(() => {
  for (const name of GLOBALS) {
    delete (globalThis as Record<string, unknown>)[name];
  }
  Object.defineProperty(globalThis, 'WebSocket', { value: REAL_WEBSOCKET, configurable: true, writable: true });
});

test('Safari on an iPhone gives the draft once to the first listener, and asks the wallet nothing more', async () => {
  const { location } = page(HOSTILE, SAFARI_IOS);
  const asked = connectedWallet();
  const client = new AiConnect();
  const first: string[] = [];
  const second: string[] = [];
  client.onCarriedQuestion((question) => first.push(question));
  client.onCarriedQuestion((question) => second.push(question));
  await tick();
  assert.deepEqual(first, ['Cancel my last order']);
  assert.deepEqual(second, []);
  assert.equal(location.href, PAGE);
  const late: string[] = [];
  client.onCarriedQuestion((question) => late.push(question));
  await tick();
  assert.deepEqual(late, []);
  assert.equal(client.state.status, 'connected');
  assert.deepEqual(asked, ['status']);
});

test('a listener that leaves before the draft is read hands it to the one that takes its place', async () => {
  page(HOSTILE, SAFARI_IOS);
  const client = new AiConnect();
  const left: string[] = [];
  const stayed: string[] = [];
  client.onCarriedQuestion((question) => left.push(question))();
  client.onCarriedQuestion((question) => stayed.push(question));
  await tick();
  assert.deepEqual(left, []);
  assert.deepEqual(stayed, ['Cancel my last order']);
  await settled(client);
});

test('a browser other than Safari on an iPhone gets no draft and keeps its address', async () => {
  for (const userAgent of [MAC_CHROME, CHROME_IOS]) {
    const { location } = page(HOSTILE, userAgent);
    const client = new AiConnect();
    const got: string[] = [];
    client.onCarriedQuestion((question) => got.push(question));
    await tick();
    assert.deepEqual(got, [], userAgent);
    assert.equal(location.href, HOSTILE);
    await settled(client);
  }
});

test('another iPhone browser\'s Safari link carries the question the module keeps, until it is cleared', async () => {
  page(PAGE, CHROME_IOS);
  const client = new AiConnect();
  const appUrl = `https://tensorpass.app/open?url=${encodeURIComponent(PAGE)}`;
  client.carryQuestion('Where is my order?');
  assert.deepEqual(client.walletRoute, {
    kind: 'iphoneBrowser', safariUrl: `x-safari-${PAGE}#aiconnect-draft=Where%20is%20my%20order%3F`, appUrl,
  });
  client.carryQuestion('');
  assert.deepEqual(client.walletRoute, { kind: 'iphoneBrowser', safariUrl: `x-safari-${PAGE}`, appUrl });
  await settled(client);
});

test('Android Chrome returns a landing tab to the starting page and restores the question as a draft once',
  async () => {
    const tab = newTab();
    const first = page(ORDERS, ANDROID_CHROME, tab);
    const client = new AiConnect();
    client.carryQuestion('Where is my order?');
    await client.handOverToApp();
    await settled(client);
    assert.equal(first.assigned.length, 1);
    const intent = INTENT.exec(first.assigned[0]);
    assert.ok(intent);
    const [, pageUrl, session] = intent;
    assert.equal(decodeURIComponent(pageUrl), ORDERS);
    assert.equal(first.assigned[0].includes(encodeURIComponent('Where is my order?')), false);
    assert.equal(first.assigned[0].includes('returnPath'), false);
    assert.equal(first.assigned[0].includes('draft'), false);

    const code = toBase64url(randomBytes(32));
    const landing = page(`https://shop.example/#tensorpass-bind=${session}.${code}`, ANDROID_CHROME, tab);
    const landingClient = new AiConnect();
    const premature: string[] = [];
    landingClient.onCarriedQuestion((question) => premature.push(question));
    await tick();
    assert.deepEqual(landing.replaced, [ORDERS]);
    assert.deepEqual(premature, []);
    assert.equal(JSON.parse(tab.session.get(DRAFT_KEY)!).text, 'Where is my order?');
    await settled(landingClient);

    const asked = connectedWallet();
    const destination = page(ORDERS, ANDROID_CHROME, tab);
    const destinationClient = new AiConnect();
    const got: string[] = [];
    destinationClient.onCarriedQuestion((question) => got.push(question));
    await tick();
    assert.deepEqual(got, ['Where is my order?']);
    assert.deepEqual(asked, ['status']);
    assert.equal(destination.location.href, ORDERS);
    assert.deepEqual(destination.replaced, []);
    assert.equal(tab.session.get(DRAFT_KEY), undefined);
    const late: string[] = [];
    destinationClient.onCarriedQuestion((question) => late.push(question));
    await tick();
    assert.deepEqual(late, []);
    await settled(destinationClient);

    page(ORDERS, ANDROID_CHROME, tab);
    const reloadClient = new AiConnect();
    const resumed: string[] = [];
    reloadClient.onCarriedQuestion((question) => resumed.push(question));
    await tick();
    assert.deepEqual(resumed, []);
    assert.equal(tab.session.get(DRAFT_KEY), undefined);
    await settled(reloadClient);
  });

test('Android Chrome starting on the home page gets the carried question as a draft there', async () => {
  const tab = newTab();
  const first = page('https://shop.example/', ANDROID_CHROME, tab);
  const client = new AiConnect();
  client.carryQuestion('Where is my order?');
  await client.handOverToApp();
  await settled(client);
  const intent = INTENT.exec(first.assigned[0]);
  assert.ok(intent);
  const [, , session] = intent;
  const code = toBase64url(randomBytes(32));
  const landing = page(`https://shop.example/#tensorpass-bind=${session}.${code}`, ANDROID_CHROME, tab);
  const landingClient = new AiConnect();
  const got: string[] = [];
  landingClient.onCarriedQuestion((question) => got.push(question));
  await tick();
  assert.deepEqual(got, ['Where is my order?']);
  assert.equal(landing.location.href, 'https://shop.example/');
  assert.deepEqual(landing.replaced, []);
  assert.deepEqual(landing.assigned, []);
  assert.equal(tab.session.get(DRAFT_KEY), undefined);
  const late: string[] = [];
  landingClient.onCarriedQuestion((question) => late.push(question));
  await tick();
  assert.deepEqual(late, []);
  await settled(landingClient);
});

test('a departing Android landing opens no socket before the destination page takes the session', async () => {
  const tab = newTab();
  const first = page(ORDERS, ANDROID_CHROME, tab);
  const client = new AiConnect();
  client.carryQuestion('Where is my order?');
  await client.handOverToApp();
  await settled(client);
  const intent = INTENT.exec(first.assigned[0]);
  assert.ok(intent);
  const [, , session] = intent;
  const code = toBase64url(randomBytes(32));
  const opened: string[] = [];
  const landing = page(`https://shop.example/#tensorpass-bind=${session}.${code}`, ANDROID_CHROME, tab);
  class RecordingSocket extends EventTarget {
    constructor(url: string) {
      super();
      opened.push(url);
      queueMicrotask(() => this.dispatchEvent(new Event('error')));
    }

    send(): void {}

    close(): void {}
  }
  Object.defineProperty(globalThis, 'WebSocket', { value: RecordingSocket, configurable: true, writable: true });
  const landingClient = new AiConnect();
  await settled(landingClient);
  assert.deepEqual(landing.replaced, [ORDERS]);
  assert.equal(landing.location.href, ORDERS);
  assert.deepEqual(opened, []);
  assert.equal(JSON.parse(tab.session.get(DRAFT_KEY)!).text, 'Where is my order?');
});

test('browsers other than Android Chrome ignore an Android stored draft', async () => {
  for (const userAgent of [MAC_CHROME, CHROME_IOS]) {
    const tab = newTab();
    const stored = JSON.stringify({ text: 'Where is my order?', at: Date.now() });
    tab.session.set(DRAFT_KEY, stored);
    page(PAGE, userAgent, tab);
    const client = new AiConnect();
    const got: string[] = [];
    client.onCarriedQuestion((question) => got.push(question));
    await tick();
    assert.deepEqual(got, [], userAgent);
    assert.equal(tab.session.get(DRAFT_KEY), stored, userAgent);
    await settled(client);
  }
});
