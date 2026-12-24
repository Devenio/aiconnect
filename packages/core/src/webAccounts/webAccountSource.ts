// The accounts a visitor without the wallet signs in to on the page: TensorPass's plan, offered when the
// site gave its site key, and OpenRouter, offered to every site. The source runs the sign in in a popup or,
// where the browser blocks it, in the page itself, keeps the credential in the site's storage, and answers
// the state the client shows while no wallet is found: signing in, connected with the account, or the
// wallet missing with the last sign in that failed, or with the key the last sign out left working, and on a site with
// a site key, TensorPass's free answers (freeAnswers/freeAnswers.ts). It keeps the visitor's pick between the signed in
// account and the wallet too, which the client reads once both can answer (client.ts). A connected
// account whose provider says what its model reads, OpenRouter, is asked once, and the state carries the answer
// from then on, so the page sends images and PDFs only to a model that reads them. The connected state names the sign
// in too (`signInId`, webAccountStore.ts), which tells a new sign in to the same account from the one before. Its chat
// session reads the credential of that sign in alone (`heldBy`). Once the visitor signed out, or another sign in
// replaced that one, the session sends no request, so a run still going on the conversation of the sign in that ended
// sends the next account none of it.

import type { ActiveWebKey, ConnectionState, WebSignInFailure } from '../connectionState.ts';
import type { ProviderSession, ReadableParts } from '../types.ts';
import { WalletRequestError } from '../walletProvider.ts';
import { FreeAnswers } from '../freeAnswers/freeAnswers.ts';
import { challengeFor, randomToken } from './pkce.ts';
import type { HttpFetch } from './openAiCompatibleSession.ts';
import { openRouterAccount, OPENROUTER_DEFAULT_MODEL } from './openRouterAccount.ts';
import {
  SIGN_IN_WAIT_MS, callbackAddress, cleanAddress, pageAddress, forgetRedirected, keepForRedirect, listenForResult,
  markWindow, openSignInWindow, pendingAnswer, redirectedSignIn, returnToOpener, windowMark,
} from './signInWindow.ts';
import type { PendingSignIn, SignInResult } from './signInWindow.ts';
import { PLAN_GATEWAY, tensorPassAccount } from './tensorPassAccount.ts';
import type { PlanLevel } from './tensorPassAccount.ts';
import type { PlanAccess } from './tensorPassPlan.ts';
import type { CredentialStore, WebAccount } from './webAccount.ts';
import { WEB_ACCOUNT_KEY, WEB_CHOICE_KEY, WebAccountStore } from './webAccountStore.ts';
import type { WebAccountId, WebCredential } from './webAccountStore.ts';

export interface WebAccountOptions {
  // The site's public key from TensorPass, which offers the TensorPass plan's sign in and TensorPass's free answers.
  siteKey?: string;
  // Whether TensorPass's free answers answer a visitor signed in to nothing, on a site with a site key: true unless
  // false. False keeps everything else the key gives, the sign in, Explore and the connector. An admin panel or a
  // back office passes false, since its questions and its tools' results carry the site's own data, which would
  // otherwise go to the free answers' providers, some of which may use the questions to train their models.
  freeAnswers?: boolean;
  // The Solana or Bitcoin address of the developer who built the site's integration, which earns them a share
  // of the plan payments of the subscribers the site brings. TensorPass's gateway checks the address.
  devId?: string;
  planGateway?: string;
  openRouterModel?: string;
  planLevel?: PlanLevel;
  // The site's return page for the sign ins, a path or an address on the page's origin that runs
  // `finishSignIn`. Without it, the provider sends the sign in back to the page itself.
  signInCallback?: string;
}

interface Watched extends PendingSignIn {
  stop: () => void;
}

// One sign in from its start: the popup it opened, null in a tab that went to the provider's page, and the
// controller that ends it. Cancelling, signing out or starting another sign in aborts it, which stops its
// code exchange and keeps everything it would still set from reaching the state.
interface Attempt {
  controller: AbortController;
  popup: Window | null;
}

export interface WebAccountSourceDeps {
  options: WebAccountOptions;
  // Called whenever the state the source answers changes.
  onChange: () => void;
  store?: WebAccountStore;
  fetch?: HttpFetch;
}

function accountsOf(options: WebAccountOptions, fetchImpl?: HttpFetch): Map<WebAccountId, WebAccount> {
  const accounts = new Map<WebAccountId, WebAccount>();
  if (options.siteKey) {
    accounts.set('tensorpass', tensorPassAccount({
      gateway: options.planGateway ?? PLAN_GATEWAY, siteKey: options.siteKey, level: options.planLevel ?? 'quick',
      devId: options.devId?.trim() || undefined, fetch: fetchImpl,
    }));
  }
  const model = options.openRouterModel ?? OPENROUTER_DEFAULT_MODEL;
  accounts.set('openrouter', openRouterAccount(model, { fetch: fetchImpl }));
  return accounts;
}

const failureOf = (account: WebAccountId, result: SignInResult): WebSignInFailure => ({
  account,
  reason: result.error === 'access_denied' ? 'declined' : 'failed',
  message: result.error ?? 'No code came back from the sign in',
});

// The store as the sign in `signInId` reads it. Once the visitor signed out, or another sign in replaced that one, a
// read throws the sign out (`account_signed_out`) where the store would give the next sign in's credential or none,
// and a renewal writes nothing. A request of the conversation that sign in answered then fails before it is sent.
function heldBy(store: WebAccountStore, signInId: string | null, name: string): CredentialStore {
  const ended = () => signInId === null || store.signInId() !== signInId;
  return {
    read: () => {
      if (ended()) {
        throw new WalletRequestError(`${name}: the visitor signed out of the account that answered this conversation`,
          401, undefined, 'account_signed_out');
      }
      return store.read();
    },
    renew: (credential) => {
      if (!ended()) {
        store.renew(credential);
      }
    },
  };
}

export class WebAccountSource {
  private readonly accounts: Map<WebAccountId, WebAccount>;
  // The chat session of each account, made for the sign in that holds the store.
  private readonly sessions = new Map<WebAccountId, { signInId: string | null; session: ProviderSession }>();
  // What each account's model reads, once its provider answered, and the lookups still running.
  private readonly reads = new Map<WebAccountId, ReadableParts>();
  private readonly readsLookups = new Map<WebAccountId, Promise<void>>();
  private pending: Watched | null = null;
  private signingIn: WebAccountId | null = null;
  private failure: WebSignInFailure | undefined;
  // The key the last sign out left working, until the next sign in.
  private activeKey: ActiveWebKey | undefined;
  private attempt: Attempt | null = null;
  private readonly onChange: () => void;
  private readonly store: WebAccountStore;
  private readonly signInCallback?: string;
  // TensorPass's free answers, on a site that set its site key and did not turn them off.
  private readonly free: FreeAnswers | null;

  constructor({ options, onChange, store = new WebAccountStore(), fetch: fetchImpl }: WebAccountSourceDeps) {
    this.onChange = onChange;
    this.store = store;
    this.accounts = accountsOf(options, fetchImpl);
    this.signInCallback = options.signInCallback;
    this.free = options.siteKey && options.freeAnswers !== false ? new FreeAnswers({
      gateway: options.planGateway ?? PLAN_GATEWAY, siteKey: options.siteKey, onChange, fetch: fetchImpl }) : null;
    globalThis.addEventListener?.('storage', (event: StorageEvent) => {
      if (event.key === WEB_ACCOUNT_KEY || event.key === WEB_CHOICE_KEY) {
        this.onChange();
      }
    });
    // A page the browser gives back from its back/forward cache missed the sign ins and sign outs of the pages that
    // followed it in the tab, so its state is read again from the store.
    globalThis.addEventListener?.('pageshow', (event: PageTransitionEvent) => {
      if (event.persisted) {
        this.onChange();
      }
    });
  }

  // The accounts the connect window offers, TensorPass first when the site has a key.
  get ids(): WebAccountId[] {
    return [...this.accounts.keys()];
  }

  state(): ConnectionState {
    if (this.signingIn) {
      return { status: 'signingIn', account: this.signingIn };
    }
    const held = this.store.read();
    const account = held ? this.accounts.get(held.account) : undefined;
    if (!account) {
      const free = this.free?.state();
      return {
        status: 'noWallet',
        ...(this.failure ? { signInFailure: this.failure } : {}),
        ...(this.activeKey ? { activeKey: this.activeKey } : {}),
        ...(free ? { free } : {}),
      };
    }
    const reads = this.readsOf(account);
    const signInId = this.store.signInId() ?? undefined;
    return { status: 'connected', providerName: account.name, model: account.model,
      session: this.sessionOf(account, signInId ?? null), account: account.id, ...(signInId ? { signInId } : {}),
      ...(reads ? { reads } : {}),
      ...(account.toolImages ? { toolImages: true } : {}) };
  }

  // Whether the visitor picked the signed in web account over the wallet for this site (client.ts).
  chosen(): boolean {
    return this.store.chosen();
  }

  // Keeps the visitor's pick for this site, the web account only while one is signed in.
  choose(web: boolean): void {
    const next = web && this.store.read() !== null;
    if (next !== this.store.chosen()) {
      this.store.choose(next);
      this.onChange();
    }
  }

  // A page loaded as a sign in's callback: a popup hands the answer to its opener and closes, and a page
  // that went to the sign in itself finishes it. Answers what the page was, or null for any other page.
  takeCallback(): 'window' | 'redirect' | null {
    const answer = pendingAnswer(location.href, windowMark());
    if (answer) {
      returnToOpener(answer);
      return 'window';
    }
    const pending = redirectedSignIn();
    const result = pendingAnswer(location.href, pending);
    if (!pending || !result) {
      return null;
    }
    forgetRedirected();
    cleanAddress();
    this.signingIn = pending.account;
    void this.finish(pending, result, this.begin(null));
    return 'redirect';
  }

  // Starts a sign in. It must run from the visitor's click, which lets the browser open the popup.
  signIn(id: WebAccountId): Promise<void> {
    const account = this.accounts.get(id);
    if (!account) {
      throw new Error(`This site offers no ${id} sign in`);
    }
    const state = randomToken(16);
    const pending: PendingSignIn = {
      account: id, state, verifier: randomToken(), redirectUri: callbackAddress(this.signInCallback),
      returnTo: pageAddress(),
    };
    this.cancel();
    const popup = openSignInWindow();
    const signal = this.begin(popup);
    this.failure = undefined;
    this.activeKey = undefined;
    this.signingIn = id;
    this.onChange();
    // A sign in cancelled while its challenge was computed goes no further. Its popup was closed by the
    // cancel, and the browser may already have handed the same named window to the newer sign in.
    return challengeFor(pending.verifier).then((challenge) => {
      if (signal.aborted) {
        return;
      }
      const url = account.authorizeUrl({ redirectUri: pending.redirectUri, state, challenge });
      if (!popup) {
        keepForRedirect(pending);
        location.assign(url);
        return;
      }
      this.watch(pending, popup, signal);
      popup.location.href = url;
    }).catch((error: Error) => {
      if (!signal.aborted) {
        this.fail({ account: id, reason: 'failed', message: error.message });
      }
    });
  }

  // Ends the sign in in progress, closing its popup and stopping its code exchange; an answer it gets later
  // is ignored.
  cancel(): void {
    this.attempt?.controller.abort();
    this.attempt?.popup?.close();
    this.attempt = null;
    this.pending?.stop();
    this.pending = null;
    if (this.signingIn) {
      this.signingIn = null;
      this.onChange();
    }
  }

  // The plan of the account that answers, when that account sells one: TensorPass's.
  planAccess(): PlanAccess | null {
    const held = this.store.read();
    const account = held ? this.accounts.get(held.account) : undefined;
    return account?.plan
      ? account.plan(heldBy(this.store, this.store.signInId(), account.name), (refused) => this.signedOut(refused))
      : null;
  }

  // Ends a sign in in progress too, so an exchange that finishes later saves no credential. An account whose
  // credential outlives the sign out gives the page where the visitor deletes it.
  async signOut(): Promise<void> {
    this.cancel();
    const held = this.store.read();
    this.store.forget();
    this.failure = undefined;
    this.activeKey = undefined;
    this.onChange();
    const account = held ? this.accounts.get(held.account) : undefined;
    if (!held || !account) {
      return;
    }
    if (account.keyPage) {
      const url = await account.keyPage(held);
      // A sign in started meanwhile owns the state.
      if (!this.signingIn && !this.store.read()) {
        this.activeKey = { account: account.id, url };
        this.onChange();
      }
    }
    await account.revoke(held);
  }

  // Waits for the popup's answer. When the page regains focus with the popup gone, the connect window
  // leaves its waiting step, and the answer is still taken if it comes: a provider page that isolates the
  // popup from its opener also makes `popup.closed` read true while the visitor is still signing in.
  private watch(pending: PendingSignIn, popup: Window, signal: AbortSignal): void {
    const stopListening = listenForResult(pending.state, (result) => {
      if (result.state === this.pending?.state) {
        this.pending.stop();
        this.pending = null;
        this.signingIn = pending.account;
        void this.finish(pending, result, signal);
      }
    });
    const onFocus = () => {
      if (popup.closed && this.signingIn === pending.account && this.pending?.state === pending.state) {
        this.signingIn = null;
        this.onChange();
      }
    };
    // The page that waits for the answer is leaving, so its sign in ends with it and clears its mark.
    const onPageHide = () => {
      if (this.pending?.state === pending.state) {
        this.cancel();
      }
    };
    window.addEventListener('focus', onFocus);
    window.addEventListener('pagehide', onPageHide);
    const timer = setTimeout(() => this.expire(pending), SIGN_IN_WAIT_MS);
    markWindow({ state: pending.state, account: pending.account });
    this.pending = {
      ...pending,
      stop: () => {
        stopListening();
        window.removeEventListener('focus', onFocus);
        window.removeEventListener('pagehide', onPageHide);
        clearTimeout(timer);
        markWindow(null);
      },
    };
  }

  // A sign in that got no answer in its time ends; one the connect window already left ends quietly.
  private expire(pending: PendingSignIn): void {
    if (this.signingIn) {
      this.fail({ account: pending.account, reason: 'expired', message: 'The sign in took too long' });
      return;
    }
    this.pending?.stop();
    this.pending = null;
  }

  // Trades the code for the credential. An attempt aborted meanwhile sets nothing: a newer sign in or a sign
  // out owns the state.
  private async finish(pending: PendingSignIn, result: SignInResult, signal: AbortSignal): Promise<void> {
    const account = this.accounts.get(pending.account);
    if (!account || !result.code) {
      this.fail(failureOf(pending.account, result));
      return;
    }
    try {
      const credential = await account.exchange({
        code: result.code, verifier: pending.verifier, redirectUri: pending.redirectUri, signal,
      });
      if (signal.aborted) {
        return;
      }
      this.store.save(credential);
      this.signingIn = null;
      this.onChange();
    } catch (error) {
      if (!signal.aborted) {
        this.fail({ account: pending.account, reason: 'failed', message: (error as Error).message ?? String(error) });
      }
    }
  }

  // The credential stopped opening its account: the visitor signs in again. A credential another tab
  // stored meanwhile stays.
  private signedOut(refused: WebCredential): void {
    this.store.forgetRefused(refused);
    this.onChange();
  }

  private begin(popup: Window | null): AbortSignal {
    this.attempt = { controller: new AbortController(), popup };
    return this.attempt.controller.signal;
  }

  // A sign in that fails keeps no popup: one that never reached the provider, as on a page without Web Crypto,
  // would stay open and blank, and one that expired would stay on the provider's page with no page waiting
  // for its answer. A popup that brought its answer back asked to close itself in `returnToOpener`, and a
  // browser may have kept it open with its close line (see `finishSignIn`), so closing it here is safe too.
  private fail(failure: WebSignInFailure): void {
    this.attempt?.popup?.close();
    this.pending?.stop();
    this.pending = null;
    this.signingIn = null;
    this.failure = failure;
    this.onChange();
  }

  // Resolves once the lookup of what the signed in account's model reads has ended, answered or failed, and at once
  // when none runs. A question waits for it, so it goes out with what the model reads.
  async readsSettled(): Promise<void> {
    const held = this.store.read();
    const account = held ? this.accounts.get(held.account) : undefined;
    if (account) {
      this.readsOf(account);
      await this.readsLookups.get(account.id);
    }
  }

  // What the account's model reads, once known. The first state that connects the account asks its provider, and the
  // answer changes the state. A failed answer leaves it unknown, and is asked again at the next connected state.
  private readsOf(account: WebAccount): ReadableParts | undefined {
    if (account.reads && !this.reads.has(account.id) && !this.readsLookups.has(account.id)) {
      const lookup = account.reads().then((reads) => {
        this.reads.set(account.id, reads);
        this.onChange();
      }, () => undefined).finally(() => this.readsLookups.delete(account.id));
      this.readsLookups.set(account.id, lookup);
    }
    return this.reads.get(account.id);
  }

  private sessionOf(account: WebAccount, signInId: string | null): ProviderSession {
    const made = this.sessions.get(account.id);
    if (made?.signInId === signInId) {
      return made.session;
    }
    const session = account.session(heldBy(this.store, signInId, account.name), (refused) => this.signedOut(refused));
    this.sessions.set(account.id, { signInId, session });
    return session;
  }
}
