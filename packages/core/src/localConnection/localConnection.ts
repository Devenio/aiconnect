// The tab's connection to the TensorPass app on an Android phone, for Chrome and the other Chromium browsers
// whose pages the app's wallet cannot reach otherwise (LOCAL_CONNECTION.md of the app). Use TensorPass hands
// the tab's new session to the app through an intent address; the app listens on the phone's loopback and
// sends the visitor back, through a landing on the site's home page the first time the site reaches the app from
// this browser (landing.ts, originBinding.ts). That landing page sends the tab back to the page it started on and
// keeps the visitor's question as a draft when the hand over carried one. When the tab becomes visible again, and
// when a page of a tab holding a session loads, the page tries the app's ports and, once the app proves itself on
// one and takes the page's proof of its origin (localChannel.ts), announces the wallet over that socket as a
// wallet announces itself, so the SDK uses it as it uses `window.aiwallet`. A session the app no longer keeps is
// forgotten (localSession.ts).
//
// Chrome freezes a tab hidden for a minute, which fails the page's sockets, and gives the tab back visible
// before it resumes it, so a socket opened as it becomes visible fails as well. The page drops its socket as
// it freezes and tries the app's ports once resumed. A page that resumes or becomes visible again also gives each
// waiting request its whole time limit again (requestLiveness.ts), since a hidden or frozen page receives the
// app's messages late.
// Whether the browser lets the site reach the loopback at all is the visitor's answer to Chrome's prompt
// (localAccess.ts), which the connect step reads before it hands the page over.

import { carriedDraftOf } from '../handOverDraft.ts';
import type { WalletProvider } from '../walletProvider.ts';
import { LocalAccessWatch } from './localAccess.ts';
import type { PermissionQuery } from './localAccess.ts';
import { isSameDocument, landingOf, returnPathOf, returnUrlOf, withoutFragment } from './landing.ts';
import type { PageAddress } from './landing.ts';
import { openChannel } from './localChannel.ts';
import type { ChannelOpener, LocalChannel, SocketFactory } from './localChannel.ts';
import { handOverAddress, SessionStore } from './localSession.ts';
import type { HandOverContext } from './localSession.ts';
import { LocalWallet } from './localWallet.ts';
import { BindingStore } from './originBinding.ts';

// What the connection needs from the browser, injected so the tests play the app's socket: the tab's storage, the
// site's storage, which a browser blocking it gives as null, and the page's address.
export interface LocalEnvironment {
  storage: Storage;
  siteStorage: Storage | null;
  address: PageAddress;
  openSocket: SocketFactory;
  now: () => number;
  permissions?: PermissionQuery;
}

export class LocalConnection {
  private readonly env: LocalEnvironment;
  private readonly sessions: SessionStore;
  private readonly bindings: BindingStore;
  private readonly wallet: LocalWallet;
  private readonly opener: ChannelOpener;
  private channel: LocalChannel | null = null;
  private opening: Promise<LocalChannel | null> | null = null;
  private watched: EventTarget | null = null;
  private frozen = false;
  // Whether the browser lets this site reach the app's ports.
  readonly access: LocalAccessWatch;
  // The session a Use TensorPass tap handed over and the app has not answered yet. Another tap hands it again,
  // so the app holds one session for the tab however often the visitor taps.
  private awaitingApp: string | null = null;
  // The hand over being made, which a tap that overlaps it shares.
  private handing: Promise<string> | null = null;
  // Whether the landing page is leaving for the page the visitor started on, so it takes no draft meanwhile.
  private returning = false;

  constructor(env: LocalEnvironment) {
    this.env = env;
    this.access = new LocalAccessWatch(env.permissions);
    this.opener = { openSocket: env.openSocket, whenGranted: (listener) => this.access.whenGranted(listener) };
    this.sessions = new SessionStore(env.storage, env.siteStorage);
    this.bindings = new BindingStore(env.siteStorage);
    this.wallet = new LocalWallet({
      open: async () => (await this.open()) !== null,
      send: (message) => this.sendOnChannel(message),
      close: () => this.channel?.end(),
    });
  }

  get provider(): WalletProvider {
    return this.wallet.provider;
  }

  /** The wallet over the app's socket, once the app proves this tab's session; null without either. */
  async connect(): Promise<WalletProvider | null> {
    return (await this.open()) ? this.wallet.provider : null;
  }

  /**
   * Makes the tab's new session and returns the address that hands it, with the page, to the app. The hand over
   * keeps the page's return path and `draft` in the site's storage for the landing page. A tap while that session
   * still waits for the app hands the same session again.
   */
  async handOver(pageUrl: string, draft = ''): Promise<string> {
    if (this.handing) {
      return this.handing;
    }
    const handing = this.beginHandOver(pageUrl, draft);
    this.handing = handing;
    try {
      return await handing;
    } finally {
      if (this.handing === handing) {
        this.handing = null;
      }
    }
  }

  private async beginHandOver(pageUrl: string, draft: string): Promise<string> {
    const binding = this.bindings.loadOrCreate().id;
    const context: HandOverContext = {
      returnPath: returnPathOf(pageUrl),
      draft: carriedDraftOf(draft) ?? undefined,
    };
    const held = this.channel ? null : await this.sessions.load();
    if (held && held.id === this.awaitingApp) {
      this.sessions.refreshHanded(held.id, this.env.now(), context);
      return handOverAddress(pageUrl, held, binding);
    }
    this.channel?.close();
    const session = await this.sessions.create(this.env.now(), context);
    this.awaitingApp = session.id;
    return handOverAddress(pageUrl, session, binding);
  }

  /**
   * The draft a hand over restored to this tab, once; null while the landing page is on its way back to the page
   * the visitor started on, without taking the stored draft, so the destination page gets it.
   */
  takeDraft(): string | null {
    if (this.returning) {
      return null;
    }
    return this.sessions.takeDraft(this.env.now());
  }

  /**
   * Takes a landing in the page's address, then connects when the page becomes visible or resumes and once now,
   * and answers a page's request for its wallet while connected. A tab without a session does nothing on any.
   */
  watch(page: Window): void {
    if (this.watched) {
      return;
    }
    this.watched = page;
    if (this.land()) {
      return;
    }
    this.sessions.pruneHanded(this.env.now());
    page.document.addEventListener('visibilitychange', () => {
      if (page.document.visibilityState === 'visible' && !this.frozen) {
        this.wallet.awake();
        void this.connect();
      }
    });
    page.document.addEventListener('freeze', () => {
      this.frozen = true;
      this.channel?.close();
    });
    page.document.addEventListener('resume', () => {
      this.frozen = false;
      this.wallet.awake();
      void this.connect();
    });
    page.addEventListener('aiwallet:request', () => {
      if (this.channel) {
        this.announce();
      }
    });
    void this.connect();
  }

  // A landing brings the session it names to this tab with its code, when this browser holds that session, and
  // the page's address loses the landing's fragment. The tab returns to the page it started on when the hand over
  // kept a same-origin path for it and the browser can navigate, and stays on the home page otherwise. A return
  // that changes only the fragment stays in this document, so the page connects and takes the draft there.
  private land(): boolean {
    const { address } = this.env;
    const landing = landingOf(address.href);
    if (!landing) {
      return false;
    }
    const adopted = this.sessions.adopt(landing, this.env.now());
    // Only this landing's fragment goes, so a fragment the site sets afterwards stays.
    const drop = (restore?: string) => {
      if (landingOf(address.href)?.session === landing.session) {
        address.replace(restore ?? withoutFragment(address.href));
      }
    };
    drop();
    const destination = adopted?.returnPath ? returnUrlOf(adopted.returnPath, address.href) : null;
    if (destination && isSameDocument(destination, address.href)) {
      address.replace(destination);
      address.again?.(() => drop(destination));
      return false;
    }
    if (destination && address.navigate) {
      try {
        address.navigate(destination);
        this.returning = true;
        return true;
      } catch {
        // A page whose browser refuses the navigation stays on the home page and connects there.
      }
    }
    address.again?.(drop);
    return false;
  }

  private open(): Promise<LocalChannel | null> {
    if (this.returning) {
      return Promise.resolve(null);
    }
    if (this.channel) {
      return Promise.resolve(this.channel);
    }
    this.opening ??= this.scan().finally(() => {
      this.opening = null;
    });
    return this.opening;
  }

  private async scan(): Promise<LocalChannel | null> {
    const session = await this.sessions.load();
    if (!session) {
      return null;
    }
    const channel = await openChannel({
      session,
      events: { onMessage: (message) => this.wallet.receive(message), onClose: (closed) => this.closed(closed) },
      opener: this.opener,
      readyFrame: (appPoint) => this.bindings.readyFrame(session, appPoint),
    });
    if (!channel) {
      // Sockets a freeze failed say nothing of the app. Otherwise the app declined or ended the session it was
      // handed, so the next tap hands a new one.
      if (!this.frozen) {
        this.awaitingApp = null;
        this.sessions.forgetEnded(this.env.now());
      }
      return null;
    }
    this.channel = channel;
    this.awaitingApp = null;
    this.sessions.connected(this.env.now());
    this.wallet.connected(channel.liveness);
    this.announce();
    return channel;
  }

  private closed(channel: LocalChannel): void {
    if (this.channel !== channel) {
      return;
    }
    this.channel = null;
    this.sessions.markAlive(this.env.now());
    this.wallet.disconnected();
  }

  private sendOnChannel(message: object): boolean {
    this.channel?.send(message);
    return this.channel !== null;
  }

  private announce(): void {
    this.watched?.dispatchEvent(new CustomEvent('aiwallet:announce', { detail: this.wallet.provider }));
  }
}

let tabConnection: LocalConnection | null = null;
let tabWindow: Window | null = null;

// Reading `sessionStorage` or `localStorage` itself throws where the browser blocks storage. A server render has
// none.
function storageOf(page: Window | undefined, kind: 'sessionStorage' | 'localStorage'): Storage | null {
  try {
    return page?.[kind] ?? null;
  } catch {
    return null;
  }
}

// How long, and at which step, the page drops a landing's fragment that a router wrote back.
const LANDING_WATCH_MS = 10_000;
const LANDING_WATCH_STEP_MS = 100;

// The page's address, whose landing fragment goes without adding an entry to the tab's history, and whose return
// navigation replaces the tab's current entry.
function addressOf(page: Window): PageAddress {
  return {
    get href() {
      return page.location.href;
    },
    replace: (address) => page.history.replaceState(page.history.state, '', address),
    navigate: (address) => page.location.replace(address),
    again: (task) => {
      const until = Date.now() + LANDING_WATCH_MS;
      const step = () => {
        task();
        if (Date.now() < until) {
          page.setTimeout(step, LANDING_WATCH_STEP_MS);
        }
      };
      page.setTimeout(step, 0);
    },
  };
}

/**
 * The connection of this tab, or null where a page cannot hold one: on a server, in a page whose browser blocks
 * storage, or in a page without WebCrypto, which browsers give secure pages only.
 */
export function localConnection(): LocalConnection | null {
  const page = (globalThis as { window?: Window }).window;
  // A browser's window never changes during a page's life, while a test that swaps `globalThis.window` gets a
  // connection of its own instead of the state of the page before it.
  if (tabConnection && tabWindow === page) {
    return tabConnection;
  }
  const storage = storageOf(page, 'sessionStorage');
  if (!page || !storage || !page.crypto?.subtle || typeof WebSocket !== 'function') {
    return null;
  }
  tabConnection = new LocalConnection({
    storage,
    siteStorage: storageOf(page, 'localStorage'),
    address: addressOf(page),
    openSocket: (url) => new WebSocket(url),
    now: () => Date.now(),
    permissions: page.navigator.permissions,
  });
  tabWindow = page;
  return tabConnection;
}
