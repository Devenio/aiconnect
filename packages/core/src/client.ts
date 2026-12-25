// A site's connection to the visitor's AI, through the AI Wallet extension that holds the visitor's
// accounts. The site asks the wallet to connect, and the wallet asks the visitor the first time;
// the site then chats through the wallet, which answers with the account the visitor picked for
// this site. The site never sees a credential. A site the visitor approved connects on its own on
// later visits, and its state follows the account the visitor picks for it in the wallet.
// On Android, Chrome and the other Chromium browsers reach the wallet through the TensorPass app on the phone,
// over the local connection the visitor starts with `handOverToApp` (localConnection/localConnection.ts).
// In a browser without the wallet, the visitor can sign in on the page to OpenRouter, or to TensorPass's
// plan when the site gave its site key (see webAccounts/webAccountSource.ts). The credential of such an
// account lives in the site's own storage, where the site's scripts can read it. Once the wallet is installed, such
// an account keeps answering while the wallet does not connect the site, a sign in to one shows on the page while it
// lasts, and once both can answer, the source the visitor picked last answers (`answerWith`), the wallet when the
// visitor picked none (`sourceState`).
// `fetch` lets the AI SDK a site already uses answer through the same connection.

import type { ConnectedState, ConnectionState } from './connectionState.ts';
import { failureCodeOf } from './failures.ts';
import type { WalletLink } from './types.ts';
import { findWallet, presentWallet, walletHostOf, WalletRequestError } from './walletProvider.ts';
import type { WalletHost, WalletLinkParams, WalletProvider, WalletRefusal } from './walletProvider.ts';
import { visitorBrowser, walletInstallUrl } from './visitorBrowser.ts';
import type { VisitorBrowser } from './visitorBrowser.ts';
import { warnMissingSiteKey } from './missingSiteKey.ts';
import { siteBeacon } from './siteBeacon.ts';
import type { SiteEvent } from './siteBeacon.ts';
import { WebAccountSource } from './webAccounts/webAccountSource.ts';
import type { WebAccountOptions } from './webAccounts/webAccountSource.ts';
import type { PlanAccess } from './webAccounts/tensorPassPlan.ts';
import type { WebAccountId } from './webAccounts/webAccountStore.ts';
import { routeWithDraft, takeDraft } from './handOverDraft.ts';
import type { LocalAccess } from './localConnection/localAccess.ts';
import { localConnection } from './localConnection/localConnection.ts';
import { untilStopped } from './untilStopped.ts';
import { visitorWalletRoute } from './walletRoute.ts';
import type { WalletRoute } from './walletRoute.ts';
import { walletDictation, walletSession } from './walletSession.ts';
import { createWalletFetch } from './wireProtocols/walletFetch.ts';
import type { WalletFetch } from './wireProtocols/walletFetch.ts';

export type { ActiveWebKey, ConnectedState, ConnectionState, WebSignInFailure } from './connectionState.ts';

// What a site sets on its client: its TensorPass site key, which turns on the free answers and the TensorPass plan's
// sign in for a visitor without the wallet and lists the site in Explore, and the models the web accounts answer
// with. A page whose client has no key gets a warning in its console (missingSiteKey.ts).
export type AiConnectOptions = WebAccountOptions;

// The options an OpenAI or Anthropic SDK client takes to answer through the wallet. The SDKs
// require an API key; the wallet never reads it, and the browser guard they keep for real keys
// does not apply, since none reaches the page.
export interface SdkOptions {
  apiKey: string;
  fetch: WalletFetch;
  dangerouslyAllowBrowser: true;
}

type Listener = (state: ConnectionState) => void;

const SDK_API_KEY = 'aiwallet';

// The states a request waits through before it knows whether the site is connected.
const SETTLING = new Set<ConnectionState['status']>(['checking', 'connecting', 'signingIn']);

const NOT_CONNECTED: Record<string, string> = {
  noWallet: 'AI Wallet is not installed in this browser, and no account is signed in on this site',
  disconnected: 'AI Wallet is not connected on this site',
};

// Which source answers once the page found the wallet (#248). A web account the site keeps answers while the wallet
// does not connect the site, so answers never stop when a visitor installs the wallet. Once both can answer, the web
// account answers when the visitor picked it, and the wallet otherwise; the state names the other source either way.
// A sign in that runs shows as it does without the wallet when the visitor picked the web account, or while the
// wallet does not connect the site. When a visitor who picked the web account cancels the sign in, that account answers
// again, and showing the wallet alone meanwhile would read as a sign out of that account to a chat, which would start
// again. While the wallet does not connect the site, a module that saw the sign in start sends the question that
// waited for it (signInStarts.ts of the React package), and the wallet's state alone would hide that sign in from it.
export function sourceState(wallet: ConnectionState, web: ConnectionState, webPicked: boolean): ConnectionState {
  if (web.status === 'signingIn' && (webPicked || wallet.status !== 'connected')) {
    return web;
  }
  if (web.status !== 'connected') {
    return wallet;
  }
  if (wallet.status !== 'connected') {
    return web;
  }
  return webPicked ? { ...web, otherSource: 'wallet' } : { ...wallet, otherSource: web.account };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const REFUSALS = new Set<unknown>(['declined', 'closed', 'interrupted'] satisfies WalletRefusal[]);

// The error state of a connection that did not go through, with the reason and the code the wallet gave.
// The error comes from the wallet's own copy of `WalletRequestError`, so both are read as fields.
function connectError(error: unknown): ConnectionState {
  const reason = (error as { reason?: unknown } | null)?.reason;
  const code = failureCodeOf(error);
  return {
    status: 'error',
    message: errorMessage(error),
    ...(REFUSALS.has(reason) ? { reason: reason as WalletRefusal } : {}),
    ...(code ? { code } : {}),
  };
}

export class AiConnect {
  // The visitor's browser, which names the install button.
  get browser(): VisitorBrowser {
    return visitorBrowser();
  }

  // Where a visitor without the wallet adds it to this browser, its store listing or the wallet's page, for
  // the connect window's link.
  get installUrl(): string {
    return walletInstallUrl(this.browser);
  }

  // Where a visitor without the wallet gets it on this device: the browser's install page, on an iPhone the AI
  // Wallet app, reached from Safari or by handing the page over from another browser, and on Android the
  // TensorPass app, which `handOverToApp` opens. The Safari link of a hand over carries `carryQuestion`'s text.
  get walletRoute(): WalletRoute {
    return routeWithDraft(visitorWalletRoute(), globalThis.location?.href ?? '', this.carried);
  }

  // Keeps the question the visitor sent before connecting, which another iPhone browser's hand over to Safari
  // carries in the page's fragment (handOverDraft.ts) and Android's `handOverToApp` keeps for the page it returns
  // to (localConnection/localSession.ts). An empty string clears it.
  carryQuestion(question: string): void {
    this.carried = question;
  }

  // Hands the question a hand over carried to this page to `listener`, for the question box as a draft the
  // visitor sends. In Safari on an iPhone or an iPad the client reads the question once from the page's fragment,
  // a moment after the first listener subscribes, and removes it; in Chrome and the other Chromium browsers on
  // Android it reads the draft the hand over kept for the page it returned to (localConnection/localSession.ts).
  // Either way the first listener still subscribed gets it once, and any other browser, and every later listener,
  // gets nothing.
  onCarriedQuestion(listener: (question: string) => void): () => void {
    if (this.carriedTaken || typeof window === 'undefined') {
      return () => undefined;
    }
    this.draftListeners.add(listener);
    queueMicrotask(() => this.handOverDraft());
    return () => this.draftListeners.delete(listener);
  }

  // Use TensorPass, on Android: opens the TensorPass app with a new session for this tab. Once the visitor is
  // back, the page connects to the app and the state follows the wallet the app answers with. Call it from
  // the visitor's click, since the browser opens an app only from one. While `localAccess` is `denied`, the
  // browser blocks the page from the app, so the visitor stays on the page.
  async handOverToApp(): Promise<void> {
    const connection = localConnection();
    if (connection && await connection.access.read() !== 'denied') {
      window.location.assign(await connection.handOver(window.location.href, this.carried));
    }
  }

  // On Android, whether the browser lets this site reach the TensorPass app on the phone: `denied` once the
  // visitor tapped Block on the browser's prompt to access apps on the device, `prompt` while the browser will
  // still ask, `granted` after Allow, and `unknown` before `onLocalAccessChange` read it or where the browser
  // does not say.
  get localAccess(): LocalAccess {
    return localConnection()?.access.state ?? 'unknown';
  }

  // Calls `listener` each time `localAccess` changes, as when the visitor allows the site again in the
  // browser's settings. The client reads the permission on Android's Chromium browsers only, the route that
  // reaches the app.
  onLocalAccessChange(listener: () => void): () => void {
    const connection = this.walletRoute.kind === 'androidApp' ? localConnection() : null;
    return connection ? connection.access.subscribe(listener) : () => undefined;
  }

  // A `fetch` for the AI SDKs: it answers their requests through the wallet, in their own protocol.
  readonly fetch: WalletFetch = createWalletFetch(() => this.connected());
  readonly sdkOptions: SdkOptions = { apiKey: SDK_API_KEY, fetch: this.fetch, dangerouslyAllowBrowser: true };
  private readonly listeners = new Set<Listener>();
  private current: ConnectionState = { status: 'checking' };
  private wallet: Promise<WalletProvider | null> | null = null;
  // The wallet once found, kept before the state it brings is set, so `walletHost` changes with that state.
  private foundWallet: WalletProvider | null = null;
  private readonly web: WebAccountSource;
  // Set once the page knows the wallet is missing: the web accounts then make the state.
  private walletMissing = false;
  // The state the wallet made, once it answered: `sourceState` reads it with the web accounts' state.
  private walletState: ConnectionState | null = null;
  // The question `carryQuestion` keeps, and the listeners of `onCarriedQuestion` until the client reads the
  // question a hand over carried.
  private carried = '';
  private carriedTaken = false;
  private readonly draftListeners = new Set<(question: string) => void>();
  // The developer's payout address the site carries, which the wallet's status, connect and chats send on.
  private readonly devId: string | undefined;
  private readonly linkParams: WalletLinkParams | undefined;
  // Tells TensorPass the page loaded with the site key and a visitor connected, for Explore (siteBeacon.ts).
  private announce: (event: SiteEvent) => void = () => undefined;

  constructor(options: AiConnectOptions = {}) {
    this.web = new WebAccountSource({ options, onChange: () => this.webChanged() });
    this.devId = options.devId?.trim() || undefined;
    this.linkParams = this.devId ? { devId: this.devId } : undefined;
    // A client built during a server render stays in the checking state, and so does a sign in's popup,
    // which hands its answer to the page that opened it and closes.
    if (typeof window !== 'undefined' && this.web.takeCallback() !== 'window') {
      warnMissingSiteKey(options.siteKey);
      this.announce = siteBeacon(options);
      this.announce('load');
      localConnection()?.watch(window);
      window.addEventListener('aiwallet:announce', (event) => {
        this.walletArrived((event as CustomEvent<WalletProvider>).detail);
      });
      this.reconnect();
    }
  }

  // The accounts a visitor without the wallet can sign in to on this site: TensorPass with a site key,
  // then OpenRouter.
  get webAccounts(): WebAccountId[] {
    return this.web.ids;
  }

  // Signs the visitor in to a web account in a popup, or in the page where the browser blocks popups. Call
  // it from the visitor's click. The state goes through `signingIn` to `connected`, or back to `noWallet`
  // with the reason the sign in failed. A visitor signed in already keeps that account until the new sign in
  // stores its credential, and goes back to it when they cancel. On a page with the wallet, the wallet's state
  // shows during the sign in once the wallet connects the site and the visitor did not pick the web account
  // (`sourceState`). While the wallet does not connect the site, the state goes through `signingIn` too, and back to
  // the state it left when the sign in fails or the visitor cancels it.
  signIn(account: WebAccountId): Promise<void> {
    return this.web.signIn(account);
  }

  cancelSignIn(): void {
    this.web.cancel();
  }

  // The TensorPass plan of the web account that answers, for the chat's offer to subscribe when the account
  // has no plan yet; null for any other account.
  planAccess(): PlanAccess | null {
    return this.web.planAccess();
  }

  // Removes the web account's credential from the site's storage, and ends a TensorPass sign in.
  signOut(): Promise<void> {
    return this.web.signOut();
  }

  // Picks the source that answers this site while the wallet and a web account can both answer it (`otherSource`):
  // 'web' for the account signed in on the page, 'wallet' for the wallet. The pick is kept in the site's storage
  // beside the web sign in, so it holds on the next visits, and a sign out forgets it.
  answerWith(source: 'wallet' | 'web'): void {
    this.web.choose(source === 'web');
  }

  get state(): ConnectionState {
    return this.current;
  }

  // Where the visitor's wallet runs: 'app' in the browser of the TensorPass app, 'local' in another browser of
  // the phone the app answers over the local connection, 'extension' in a browser extension, null while no
  // wallet is known. A wallet the page holds on load is known at once; one that
  // announces itself later is known when the state leaves `checking`, so a listener of the state reads it.
  get walletHost(): WalletHost | null {
    return walletHostOf(this.foundWallet ?? presentWallet());
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  // Asks the wallet to let this site use the visitor's AI. The wallet asks the visitor the first time.
  async connect(): Promise<void> {
    const wallet = await this.findWallet();
    if (!wallet) {
      this.walletGone();
      return;
    }
    // Connecting the wallet picks it: once the site is connected, the wallet answers.
    this.web.choose(false);
    this.setWalletState({ status: 'connecting' });
    try {
      this.apply(wallet, (await wallet.request('connect', this.linkParams)) as WalletLink);
    } catch (error) {
      this.setWalletState(connectError(error));
    }
  }

  // Disconnects the wallet from this site, or signs the visitor out of the web account that answers.
  async disconnect(): Promise<void> {
    if (this.current.status === 'connected' && this.current.account) {
      await this.signOut();
      return;
    }
    const wallet = await this.findWallet();
    await wallet?.request('disconnect');
    if (wallet) {
      this.setWalletState({ status: 'disconnected' });
    } else {
      this.walletGone();
    }
  }

  // The connected state of the site, once the status check or the visitor's approval is over.
  private async connected(): Promise<ConnectedState> {
    if (typeof window === 'undefined') {
      throw new WalletRequestError('AI Wallet answers in the browser only', 401);
    }
    const state = await this.settledState();
    if (state.status === 'connected') {
      return state;
    }
    if (state.status === 'error') {
      throw new WalletRequestError(state.message, 401, state.reason, state.code ?? 'site_not_connected');
    }
    throw new WalletRequestError(NOT_CONNECTED[state.status], 401, undefined, 'site_not_connected');
  }

  /**
   * The state once the status check, the visitor's approval or a sign in is over, and, for an account signed in on
   * the page, once the lookup of what its model reads has ended. A question sent right after the sign in reads its
   * connection here, so the images and files it carries go as the model reads them. With `signal`, the wait rejects
   * with the signal's reason as soon as it aborts.
   */
  settledState(signal?: AbortSignal): Promise<ConnectionState> {
    return untilStopped(this.settledReads(), signal);
  }

  private async settledReads(): Promise<ConnectionState> {
    for (;;) {
      const state = await this.settledStatus();
      if (state.status !== 'connected' || !state.account) {
        return state;
      }
      await this.web.readsSettled();
      if (!SETTLING.has(this.current.status)) {
        return this.current;
      }
    }
  }

  private settledStatus(): Promise<ConnectionState> {
    if (!SETTLING.has(this.current.status)) {
      return Promise.resolve(this.current);
    }
    return new Promise((resolve) => {
      const unsubscribe = this.subscribe((state) => {
        if (!SETTLING.has(state.status)) {
          unsubscribe();
          resolve(state);
        }
      });
    });
  }

  // The wallet the page announces, or the one the TensorPass app answers with when this tab holds a session.
  private findWallet(): Promise<WalletProvider | null> {
    this.wallet ??= findWallet()
      .then(async (wallet) => wallet ?? await localConnection()?.connect() ?? null)
      .then((wallet) => wallet && this.adopt(wallet));
    return this.wallet;
  }

  private adopt(wallet: WalletProvider): WalletProvider {
    this.foundWallet = wallet;
    wallet.onLink((link) => this.apply(wallet, link));
    return wallet;
  }

  // A wallet that announces itself once the page settled without one, as the TensorPass app's does when the
  // visitor comes back to Chrome from it, becomes the page's wallet.
  private walletArrived(wallet: WalletProvider | null | undefined): void {
    if (!wallet?.isAIWallet || !this.walletMissing) {
      return;
    }
    this.walletMissing = false;
    // A web account may be answering. Keep it available during the check and honour a sign out before the reply.
    this.walletState = { status: 'checking' };
    this.wallet = Promise.resolve(this.adopt(wallet));
    void this.reconnect();
    this.publish();
  }

  // A site the visitor already approved connects without asking anything.
  private async reconnect(): Promise<void> {
    const wallet = await this.findWallet();
    if (!wallet) {
      this.walletGone();
      return;
    }
    // A connect, a disconnect or a link notice during the check sets a newer state, which the check's answer
    // must not overwrite. A wallet whose `request` throws before it returns a promise fails the check as a rejection
    // does. AI Wallet's page script throws so on a page served over plain HTTP from a network address, where
    // `crypto.randomUUID` is missing, and the page would stay on `checking` for good.
    const checked = this.walletState;
    const link = await (async () => wallet.request('status', this.linkParams))()
      .catch((): WalletLink => ({ connected: false }));
    if (this.walletState === checked) {
      this.apply(wallet, link as WalletLink);
    }
  }

  private handOverDraft(): void {
    const [listener] = this.draftListeners;
    if (this.carriedTaken || !listener) {
      return;
    }
    this.carriedTaken = true;
    this.draftListeners.clear();
    const { kind } = this.walletRoute;
    let draft: string | null = null;
    if (kind === 'iphoneSafari') {
      draft = takeDraft(window);
    } else if (kind === 'androidApp') {
      draft = localConnection()?.takeDraft() ?? null;
    }
    if (draft) {
      listener(draft);
    }
  }

  private walletGone(): void {
    this.walletMissing = true;
    this.publish();
  }

  private webChanged(): void {
    this.publish();
  }

  private setWalletState(state: ConnectionState): void {
    this.walletState = state;
    this.publish();
  }

  // The state the page shows: the web accounts' without the wallet, and with it, the source `sourceState` picks once
  // the wallet answered its status check.
  private publish(): void {
    if (this.walletMissing) {
      this.setState(this.web.state());
    } else if (this.walletState) {
      const web = this.web.state();
      // A late wallet must leave a sign in already on screen there until the visitor finishes or cancels it.
      if (this.current.status === 'signingIn' && web.status === 'signingIn') {
        return;
      }
      this.setState(sourceState(this.walletState, web, this.web.chosen()));
    }
  }

  private apply(wallet: WalletProvider, link: WalletLink): void {
    if (!link.connected) {
      this.setWalletState({ status: 'disconnected' });
      return;
    }
    const dictation = walletDictation(wallet, link);
    this.setWalletState({
      status: 'connected',
      providerName: link.providerName,
      model: link.model,
      session: walletSession(wallet, link, this.devId),
      ...(link.reads ? { reads: link.reads } : {}),
      ...(dictation ? { dictation } : {}),
      ...(link.toolImages === true ? { toolImages: true } : {}),
    });
  }

  private setState(state: ConnectionState): void {
    this.current = state;
    if (state.status === 'connected') {
      this.announce('connect');
    }
    for (const listener of this.listeners) {
      listener(state);
    }
  }
}
