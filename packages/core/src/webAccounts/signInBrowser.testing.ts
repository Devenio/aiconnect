// The browser the sign in tests play, and a page of the site in it that signs in to a web account.

import type { ConnectionState } from '../connectionState.ts';
import type { HttpFetch } from './openAiCompatibleSession.ts';
import { WebAccountSource } from './webAccountSource.ts';
import { WebAccountStore } from './webAccountStore.ts';
import type { KeyValueStorage } from './webAccountStore.ts';

export const ORIGIN = 'https://shop.example';

export function mapStorage(): KeyValueStorage {
  const values = new Map<string, string>();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => void values.set(key, value),
    removeItem: (key) => void values.delete(key),
  };
}

export interface Browser {
  popups: { location: { href: string }; closed: boolean; close: () => void }[];
  assigned: string[];
  replaced: string[];
  closedSelf: number;
  // Delivers a message to the page as `postMessage` does, from the origin given.
  deliver: (data: unknown, origin: string) => void;
}

const GLOBALS = ['window', 'location', 'history', 'localStorage', 'sessionStorage'];

// A page of the site in a browser: one window, its address, its history and its two storages. A popup the
// page opens shares the window here, as a page of the same origin shares the storage.
export function installBrowser({ href, popups = true }: { href: string; popups?: boolean }): Browser {
  const target = new EventTarget();
  const browser: Browser = {
    popups: [], assigned: [], replaced: [], closedSelf: 0,
    deliver: (data, origin) => target.dispatchEvent(new MessageEvent('message', { data, origin })),
  };
  const location = {
    href,
    get origin() {
      return new URL(this.href).origin;
    },
    assign: (url: string) => browser.assigned.push(url),
    replace: (url: string) => browser.replaced.push(url),
  };
  const window = Object.assign(target, {
    opener: {
      postMessage: (data: unknown, origin: string) => origin === location.origin && browser.deliver(data, origin),
    },
    // The sign in's window has a name, so the browser hands an open one to the next `window.open`.
    open: () => {
      if (!popups) {
        return null;
      }
      const open = browser.popups.find((popup) => !popup.closed);
      if (open) {
        return open;
      }
      const popup = { location: { href: 'about:blank' }, closed: false, close: () => (popup.closed = true) };
      browser.popups.push(popup);
      return popup;
    },
    close: () => (browser.closedSelf += 1),
  });
  Object.defineProperty(window, 'closed', { get: () => browser.closedSelf > 0, configurable: true });
  const history = {
    state: null,
    replaceState: (_state: unknown, _title: string, url: string) => (location.href = url),
  };
  const values = { window, location, history, localStorage: mapStorage(), sessionStorage: mapStorage() };
  for (const name of GLOBALS) {
    const value = values[name as keyof typeof values];
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  }
  return browser;
}

// Takes the played browser away, for the `afterEach` of a test file.
export function removeBrowser(): void {
  for (const name of GLOBALS) {
    delete (globalThis as Record<string, unknown>)[name];
  }
}

export const exchangeFetch: HttpFetch = async (url) => (url.endsWith('/oauth/token')
  ? Response.json({ access_token: 'tpp-1', refresh_token: 'tpr-1', expires_in: 900 })
  : Response.json({ key: 'sk-or-1' }));

// A page's sign ins, with the changes of state it told its chat.
export function source(store = new WebAccountStore(mapStorage()), fetch = exchangeFetch, signInCallback?: string) {
  const changes: ConnectionState[] = [];
  const web: WebAccountSource = new WebAccountSource({
    options: { siteKey: 'tpk_site', planGateway: 'https://gateway.test', signInCallback },
    onChange: () => changes.push(web.state()),
    store,
    fetch,
  });
  return { web, changes, store };
}

// Settles with the first state of that status.
export const until = (changes: ConnectionState[], status: string) => new Promise<ConnectionState>((resolve) => {
  const check = () => {
    const found = changes.find((change) => change.status === status);
    if (found) {
      resolve(found);
    } else {
      setTimeout(check, 1);
    }
  };
  check();
});
