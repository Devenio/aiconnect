import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import type { TestContext } from 'node:test';
import { AiConnect } from './client.ts';
import type { ConnectionState } from './connectionState.ts';
import type { WalletLink } from './types.ts';
import type { WalletProvider } from './walletProvider.ts';
import { markWindow, SIGN_IN_WAIT_MS } from './webAccounts/signInWindow.ts';
import { WEB_ACCOUNT_KEY } from './webAccounts/webAccountStore.ts';

const GLOBALS = ['window', 'location', 'localStorage'];

// A page of the site without the wallet: nothing answers the wallet's announce request.
function pageWithoutWallet(stored: Map<string, string>): void {
  const localStorage = {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => void stored.set(key, value),
    removeItem: (key: string) => void stored.delete(key),
  };
  const values = {
    window: Object.assign(new EventTarget(), { localStorage }),
    location: { href: 'https://shop.example/', origin: 'https://shop.example' },
    localStorage,
  };
  for (const [name, value] of Object.entries(values)) {
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  }
}

afterEach(() => {
  for (const name of GLOBALS) {
    delete (globalThis as Record<string, unknown>)[name];
  }
});

function settled(client: AiConnect): Promise<ConnectionState> {
  return new Promise((resolve) => {
    const unsubscribe = client.subscribe((state) => {
      if (state.status !== 'checking') {
        unsubscribe();
        resolve(state);
      }
    });
  });
}

const catalog = async () => Response.json({ data: { architecture: { input_modalities: ['text'] } } });

test('without the wallet, a web account signed in on an earlier visit connects the site', async (t) => {
  t.mock.method(globalThis, 'fetch', catalog);
  const stored = new Map([[WEB_ACCOUNT_KEY, JSON.stringify({ account: 'openrouter', key: 'sk-or-1' })]]);
  pageWithoutWallet(stored);
  const client = new AiConnect({ openRouterModel: 'vendor/model' });
  const state = await client.settledState();
  assert.equal(state.status, 'connected');
  assert.equal(state.status === 'connected' && state.account, 'openrouter');
  assert.equal(state.status === 'connected' && state.model, 'vendor/model');
  assert.deepEqual(state.status === 'connected' && state.reads, { image: false, pdf: false });
  assert.deepEqual(client.webAccounts, ['openrouter']);
  await client.disconnect();
  assert.equal(client.state.status, 'noWallet');
  assert.equal(stored.has(WEB_ACCOUNT_KEY), false);
});

test('with neither the wallet nor a web account, a site key offers the free answers and TensorPass first',
  async () => {
    pageWithoutWallet(new Map());
    const client = new AiConnect({ siteKey: 'tpk_site' });
    const state = await settled(client);
    assert.equal(state.status, 'noWallet');
    assert.equal(state.status === 'noWallet' && state.free?.session?.model, 'free');
    assert.deepEqual(client.webAccounts, ['tensorpass', 'openrouter']);
  });

test('a site key with freeAnswers false offers TensorPass first and no free answers', async () => {
  pageWithoutWallet(new Map());
  const client = new AiConnect({ siteKey: 'tpk_site', freeAnswers: false });
  const state = await settled(client);
  assert.equal(state.status, 'noWallet');
  assert.equal(state.status === 'noWallet' && state.free, undefined);
  assert.deepEqual(client.webAccounts, ['tensorpass', 'openrouter']);
});

test('an expired window mark does not trap AiConnect on an unrelated ?code= URL', async () => {
  const stored = new Map<string, string>();
  pageWithoutWallet(stored);
  location.href = 'https://shop.example/?code=PROMO20';
  markWindow({ state: 'stale-state', account: 'openrouter' }, Date.now() - SIGN_IN_WAIT_MS - 1);
  const client = new AiConnect({ siteKey: 'tpk_site' });
  assert.equal((await settled(client)).status, 'noWallet');
  assert.equal(stored.has('aiconnect:sign-in-window'), false);
});

// A wallet whose status check and approval each wait until the test answers them, as when the visitor clicks
// Connect while the page still checks the wallet's status.
function slowWallet(arrival: 'present' | 'announce' = 'present') {
  const answers: Partial<Record<'status' | 'connect' | 'link', (link: WalletLink) => void>> = {};
  const wallet: WalletProvider = {
    isAIWallet: true,
    host: 'extension',
    onLink: (listener) => {
      answers.link = listener;
      return () => { delete answers.link; };
    },
    request: (method) => {
      if (method === 'status' || method === 'connect') {
        return new Promise<WalletLink>((resolve) => {
          answers[method] = resolve;
        });
      }
      return Promise.resolve({ connected: false });
    },
  };
  Object.defineProperty(globalThis, 'aiwallet', { value: wallet, configurable: true, writable: true });
  if (arrival === 'announce') {
    window.dispatchEvent(new CustomEvent('aiwallet:announce', { detail: wallet }));
  }
  return answers;
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
const APPROVED: WalletLink = { connected: true, providerName: 'Claude', model: 'Auto' };

// The client asked to connect while its status check is still pending.
async function connectingDuringCheck() {
  pageWithoutWallet(new Map());
  const answers = slowWallet();
  const client = new AiConnect();
  await tick();
  const connecting = client.connect();
  await tick();
  assert.equal(client.state.status, 'connecting');
  return { client, answers, connecting };
}

afterEach(() => {
  delete (globalThis as Record<string, unknown>).aiwallet;
});

test('a link notice revoking approval during the status check keeps the site disconnected', async () => {
  pageWithoutWallet(new Map());
  const answers = slowWallet();
  const client = new AiConnect();
  await tick();
  assert.ok(answers.link);
  assert.ok(answers.status);
  answers.link({ connected: false });
  assert.equal(client.state.status, 'disconnected');
  answers.status(APPROVED);
  await tick();
  assert.equal(client.state.status, 'disconnected');
});

test('a status check that ends during the approval leaves the connect to finish', async () => {
  const { client, answers, connecting } = await connectingDuringCheck();
  answers.status?.({ connected: false });
  await tick();
  assert.equal(client.state.status, 'connecting');
  answers.connect?.(APPROVED);
  await connecting;
  assert.equal(client.state.status, 'connected');
});

test('a status check that ends after the approval keeps the site connected', async () => {
  const { client, answers, connecting } = await connectingDuringCheck();
  answers.connect?.(APPROVED);
  await connecting;
  answers.status?.({ connected: false });
  await tick();
  assert.equal(client.state.status, 'connected');
});

test('a disconnect during the approval, then the approval, ends connected as the wallet says', async () => {
  const { client, answers, connecting } = await connectingDuringCheck();
  await client.disconnect();
  assert.equal(client.state.status, 'disconnected');
  answers.connect?.(APPROVED);
  await connecting;
  assert.equal(client.state.status, 'connected');
});

// An Anthropic request whose tool result holds an image, as an app's SDK sends it through `client.fetch`.
const COVER_REQUEST = { model: 'x', max_tokens: 100, messages: [
  { role: 'user', content: 'The cover of Dune?' },
  { role: 'assistant', content: [{ type: 'tool_use', id: 'c1', name: 'cover', input: {} }] },
  { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'c1', content: [
    { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBO' } },
  ] }] },
] };

test('an older wallet\'s link takes no tool images, and the fetch refuses the image an app sends it', async () => {
  const { client, answers, connecting } = await connectingDuringCheck();
  answers.connect?.({ ...APPROVED, reads: { image: true, pdf: true } });
  await connecting;
  assert.equal(client.state.status === 'connected' && 'toolImages' in client.state, false);
  const response = await client.fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST', body: JSON.stringify(COVER_REQUEST),
  });
  assert.equal(response.status, 400);
  assert.match((await response.json()).error.message, /Claude cannot take the images inside these tool results/);
});

test('a wallet\'s link that takes tool images says so in the state', async () => {
  const { client, answers, connecting } = await connectingDuringCheck();
  answers.connect?.({ ...APPROVED, reads: { image: true, pdf: true }, toolImages: true });
  await connecting;
  assert.equal(client.state.status === 'connected' && client.state.toolImages, true);
});

test('settledState waits when a sign in begins while readsSettled is still in flight', async (t) => {
  const stored = new Map([[WEB_ACCOUNT_KEY, JSON.stringify({ account: 'openrouter', key: 'sk-or-1' })]]);
  pageWithoutWallet(stored);
  Object.assign(window, { open: () => ({ close: () => {}, closed: false, location: { href: '' } }) });
  let releaseModels!: () => void;
  const modelsGate = new Promise<void>((resolve) => {
    releaseModels = resolve;
  });
  const previousFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    if (String(input).includes('openrouter.ai/api/v1/models')) {
      await modelsGate;
      return new Response(JSON.stringify({ data: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    return new Response('{}', { status: 200 });
  }) as typeof fetch;
  t.after(() => {
    globalThis.fetch = previousFetch;
  });

  const client = new AiConnect({ siteKey: 'tpk_site', openRouterModel: 'vendor/model' });
  const initial = await settled(client);
  assert.equal(initial.status, 'connected');

  const waiting = client.settledState();
  void client.signIn('tensorpass');
  assert.equal(client.state.status, 'signingIn');
  releaseModels();

  const pending = await Promise.race([
    waiting,
    new Promise<'pending'>((resolve) => setTimeout(() => resolve('pending'), 50)),
  ]);
  assert.equal(pending, 'pending');

  client.cancelSignIn();
  assert.equal((await waiting).status, 'connected');
});

// The account menu offers Connect as soon as the page sees a wallet. A web account can be answering already,
// so the state visible to the visitor need not be 'noWallet' when the wallet announces itself.
async function signedInWithoutWallet() {
  const stored = new Map([[WEB_ACCOUNT_KEY, JSON.stringify({ account: 'openrouter', key: 'fixture' })]]);
  pageWithoutWallet(stored);
  const client = new AiConnect();
  assert.equal((await settled(client)).status, 'connected');
  assert.equal(client.walletHost, null);
  return client;
}

test('a wallet announced while a web account answers takes Connect and keeps the web account available', async (t) => {
  t.mock.method(globalThis, 'fetch', catalog);
  const client = await signedInWithoutWallet();
  const answers = slowWallet('announce');
  await tick();
  assert.equal(client.walletHost, 'extension');
  assert.ok(answers.status);
  const connecting = client.connect();
  await tick();
  assert.ok(answers.connect);
  answers.connect(APPROVED);
  await connecting;
  answers.status({ connected: false });
  await tick();
  const state = client.state;
  assert.equal(state.status, 'connected');
  assert.equal(state.providerName, 'Claude');
  assert.equal(state.otherSource, 'openrouter');
  client.answerWith('web');
  const web = client.state;
  assert.equal(web.status, 'connected');
  assert.equal(web.account, 'openrouter');
  assert.equal(web.otherSource, 'wallet');
});

test('signing out while a late wallet checks the site immediately stops showing the web account', async (t) => {
  t.mock.method(globalThis, 'fetch', catalog);
  const client = await signedInWithoutWallet();
  const answers = slowWallet('announce');
  await tick();
  await client.signOut();
  assert.equal(client.state.status, 'checking');
  assert.ok(answers.status);
  answers.status(APPROVED);
  const state = await client.settledState();
  assert.equal(state.status, 'connected');
  assert.equal(state.providerName, 'Claude');
  assert.equal(state.otherSource, undefined);
});

test('a wallet announced during a web sign in is available when the visitor cancels it', async () => {
  pageWithoutWallet(new Map());
  Object.assign(window, { open: () => ({ close: () => undefined, closed: false, location: { href: '' } }) });
  const client = new AiConnect();
  await client.settledState();
  await client.signIn('openrouter');
  const answers = slowWallet('announce');
  await tick();
  answers.status?.({ connected: false });
  await tick();
  const during = client.state.status;
  client.cancelSignIn();
  assert.equal(during, 'signingIn');
  assert.equal(client.state.status, 'disconnected');
  assert.ok(answers.link);
  answers.link(APPROVED);
  assert.equal((await client.settledState()).status, 'connected');
});

// OpenRouter's key exchange and model catalog, and the popup of its sign in, which hands its answer back to the page
// as the return page does.
function playedOpenRouter(t: TestContext) {
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => (String(input).endsWith('/auth/keys')
    ? Response.json({ key: 'sk-or-1' })
    : catalog()));
  const popup = { close: () => undefined, closed: false, location: { href: '' } };
  Object.assign(window, { open: () => popup });
  return {
    answer: () => {
      const state = new URL(popup.location.href).searchParams.get('state');
      const data = { type: 'aiconnect:sign-in', state, code: 'code-1' };
      window.dispatchEvent(new MessageEvent('message', { data, origin: location.origin }));
    },
  };
}

test('with the wallet installed and the site not connected in it, a web sign in shows until it ends', async (t) => {
  pageWithoutWallet(new Map());
  const openRouter = playedOpenRouter(t);
  const answers = slowWallet();
  const client = new AiConnect();
  // The statuses the page shows in turn. The account's state comes again once the catalog says what its model reads.
  const states: string[] = [];
  client.subscribe((state) => {
    if (state.status !== states.at(-1)) {
      states.push(state.status);
    }
  });
  await tick();
  answers.status?.({ connected: false });
  await tick();
  // A sign in left waiting keeps its timer, and the test runner with it, so the test ends it while the page is there.
  try {
    await client.signIn('openrouter');
    assert.equal(client.state.status, 'signingIn');
    client.cancelSignIn();
    assert.equal(client.state.status, 'disconnected');
    await client.signIn('openrouter');
    openRouter.answer();
    const state = await client.settledState();
    assert.equal(state.status === 'connected' && state.account, 'openrouter');
    assert.deepEqual(states, ['disconnected', 'signingIn', 'disconnected', 'signingIn', 'connected']);
  } finally {
    client.cancelSignIn();
  }
});
