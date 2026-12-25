// Which source answers once a visitor who signed in on the page installs AI Wallet (#248): the web account while the
// wallet does not connect the site, then the source the visitor picked last, kept for the site, and the wallet when
// the visitor picked none.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { AiConnect, sourceState } from './client.ts';
import type { ConnectionState } from './connectionState.ts';
import type { ProviderSession, WalletLink } from './types.ts';
import { WalletRequestError } from './walletProvider.ts';
import type { WalletProvider } from './walletProvider.ts';
import { WEB_ACCOUNT_KEY, WEB_CHOICE_KEY } from './webAccounts/webAccountStore.ts';

const GLOBALS = ['window', 'location', 'localStorage', 'aiwallet'];
const SIGNED_IN = JSON.stringify({ account: 'openrouter', key: 'sk-or-1' });
const CLAUDE: WalletLink = { connected: true, providerName: 'Claude', model: 'claude-test' };

// A page of the site whose storage is `stored`, with AI Wallet installed. The wallet answers its status check with
// `status`, and the visitor's approval with what `approval` gives. `notify` sends the page a link notice, as the
// wallet does when the visitor disconnects the site in it.
function pageWithWallet(
  stored: Map<string, string>, status: WalletLink, approval = async (): Promise<WalletLink> => CLAUDE,
) {
  const localStorage = {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => void stored.set(key, value),
    removeItem: (key: string) => void stored.delete(key),
  };
  const links: ((link: WalletLink) => void)[] = [];
  const wallet: WalletProvider = {
    isAIWallet: true,
    host: 'extension',
    onLink: (listener) => {
      links.push(listener);
      return () => undefined;
    },
    request: (method) => (method === 'connect' ? approval() : Promise.resolve(method === 'status' ? status : {})),
  };
  const values = {
    window: Object.assign(new EventTarget(), { localStorage }),
    location: { href: 'https://shop.example/', origin: 'https://shop.example' },
    localStorage,
    aiwallet: wallet,
  };
  for (const [name, value] of Object.entries(values)) {
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  }
  return { notify: (link: WalletLink) => links.forEach((listener) => listener(link)) };
}

// Restoring the saved account asks OpenRouter what its model reads, even when the wallet answers.
beforeEach((t) => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    data: { architecture: { input_modalities: ['text', 'image'] } },
  }));
});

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

// Who answers: the web account by its name, the wallet's provider, or the status when nothing answers.
function answering(state: ConnectionState): string {
  if (state.status !== 'connected') {
    return state.status;
  }
  return `${state.account ?? state.providerName}${state.otherSource ? ` (or ${state.otherSource})` : ''}`;
}

const session = {} as ProviderSession;
const WEB: ConnectionState = { status: 'connected', providerName: 'OpenRouter', session, account: 'openrouter' };
const WALLET: ConnectionState = { status: 'connected', providerName: 'Claude', session };

test('the rule: the web account answers until the wallet connects the site, then the pick decides', () => {
  const asking: ConnectionState[] = [
    { status: 'disconnected' }, { status: 'connecting' }, { status: 'error', message: 'x' },
  ];
  const signingIn: ConnectionState = { status: 'signingIn', account: 'openrouter' };
  for (const wallet of asking) {
    assert.equal(sourceState(wallet, WEB, false), WEB);
    assert.equal(sourceState(wallet, signingIn, false), signingIn);
    assert.equal(sourceState(wallet, { status: 'noWallet' }, false), wallet);
  }
  assert.equal(sourceState(WALLET, signingIn, false), WALLET);
  assert.equal(answering(sourceState(WALLET, WEB, false)), 'Claude (or openrouter)');
  assert.equal(answering(sourceState(WALLET, WEB, true)), 'openrouter (or wallet)');
  assert.equal(sourceState(WALLET, { status: 'noWallet' }, true), WALLET);
});

test('with the wallet installed and the site not connected in it, the web account keeps answering', async () => {
  const stored = new Map([[WEB_ACCOUNT_KEY, SIGNED_IN]]);
  pageWithWallet(stored, { connected: false });
  const client = new AiConnect();
  const web = await client.settledState();
  assert.equal(answering(web), 'openrouter');
  assert.deepEqual(web.status === 'connected' && web.reads, { image: true, pdf: false });
  assert.equal(client.walletHost, 'extension');

  await client.connect();
  assert.equal(answering(client.state), 'Claude (or openrouter)');
  assert.equal(client.state.status === 'connected' && client.state.reads, undefined);
});

test('a declined connect leaves the web account answering', async () => {
  pageWithWallet(new Map([[WEB_ACCOUNT_KEY, SIGNED_IN]]), { connected: false }, async () => {
    throw new WalletRequestError('The visitor declined', 403, 'declined');
  });
  const client = new AiConnect();
  await settled(client);
  await client.connect();
  assert.equal(answering(client.state), 'openrouter');
});

test('once both can answer, the wallet does until the visitor picks the web account, kept for the site', async () => {
  const stored = new Map([[WEB_ACCOUNT_KEY, SIGNED_IN]]);
  pageWithWallet(stored, CLAUDE);
  const client = new AiConnect();
  assert.equal(answering(await settled(client)), 'Claude (or openrouter)');

  client.answerWith('web');
  assert.equal(answering(client.state), 'openrouter (or wallet)');
  assert.equal(stored.get(WEB_CHOICE_KEY), 'web');
  assert.equal(answering(await settled(new AiConnect())), 'openrouter (or wallet)');

  client.answerWith('wallet');
  assert.equal(answering(client.state), 'Claude (or openrouter)');
  assert.equal(stored.has(WEB_CHOICE_KEY), false);
});

test('signing out of the picked web account hands the answers to the wallet and forgets the pick', async () => {
  const stored = new Map([[WEB_ACCOUNT_KEY, SIGNED_IN], [WEB_CHOICE_KEY, 'web']]);
  pageWithWallet(stored, CLAUDE);
  const client = new AiConnect();
  assert.equal(answering(await settled(client)), 'openrouter (or wallet)');
  await client.signOut();
  assert.equal(answering(client.state), 'Claude');
  assert.equal(stored.size, 0);
});

test('a wallet that disconnects the site hands the answers back to the web account, and connecting it again picks it',
  async () => {
    const stored = new Map([[WEB_ACCOUNT_KEY, SIGNED_IN], [WEB_CHOICE_KEY, 'web']]);
    const { notify } = pageWithWallet(stored, CLAUDE);
    const client = new AiConnect();
    await settled(client);
    notify({ connected: false });
    assert.equal(answering(client.state), 'openrouter');
    await client.connect();
    assert.equal(answering(client.state), 'Claude (or openrouter)');
    assert.equal(stored.has(WEB_CHOICE_KEY), false);
  });

test('a sign in that runs while the visitor picked the web account shows on the page, and cancelling it gives the '
  + 'answers back to that account', async () => {
  const stored = new Map([[WEB_ACCOUNT_KEY, SIGNED_IN], [WEB_CHOICE_KEY, 'web']]);
  pageWithWallet(stored, CLAUDE);
  Object.assign(window, { open: () => ({ close: () => undefined, closed: false, location: { href: '' } }) });
  const client = new AiConnect();
  assert.equal(answering(await settled(client)), 'openrouter (or wallet)');
  void client.signIn('openrouter');
  assert.equal(answering(client.state), 'signingIn');
  client.cancelSignIn();
  assert.equal(answering(client.state), 'openrouter (or wallet)');

  client.answerWith('wallet');
  void client.signIn('openrouter');
  assert.equal(answering(client.state), 'Claude', 'the wallet the visitor picked answers during the sign in');
  client.cancelSignIn();
  assert.equal(answering(client.state), 'Claude (or openrouter)');
});

test('without a web account signed in, picking it changes nothing', async () => {
  const stored = new Map<string, string>();
  pageWithWallet(stored, CLAUDE);
  const client = new AiConnect();
  assert.equal(answering(await settled(client)), 'Claude');
  client.answerWith('web');
  assert.equal(answering(client.state), 'Claude');
  assert.equal(stored.size, 0);
});
