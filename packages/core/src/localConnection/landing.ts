// The landing of a hand over: the site's home page, which the TensorPass app opens in the browser with the session's
// id and a one time code in its fragment, `#tensorpass-bind=<session id>.<code>`, when the page has no origin binding
// the app knows (localSession.ts). The browser gives that fragment only to a page loaded at the site's origin, and
// leaves it out of its request to the site's server. The app lands on the home page alone, since a server's
// redirect carries the fragment to its target, and the path and query of the handed over address, which any app
// can write, could name a redirect off the site. The page takes the code at once and drops the fragment, so the
// code stays in neither the address bar nor the tab's history. The hand over keeps the starting page's path in the
// site's storage, and the landing tab returns to it only when it is a same-origin path of the site, never looping
// back to the home page it is already on.

import { parsedAddress } from '../address.ts';
import { fromBase64url, SECRET_BYTES, SESSION_BYTES } from './frameCipher.ts';

const LANDING_PREFIX = '#tensorpass-bind=';

export interface Landing {
  session: string;
  code: Uint8Array<ArrayBuffer>;
}

// The page's address as the landing sets and reads it, injected so the tests give their own. `navigate` replaces
// the tab's address to return to the page the visitor started on, where the browser has one. `again` runs a task
// once more at each step of the first seconds of the page, while a framework's router may still write back the
// address it read at load: Next.js hydrates after a client built during render took the landing, and puts the
// fragment back in the address bar and the tab's history (measured on 20 December 2026: the client dropped it 198 ms
// after the load, the router wrote it back 4 ms later).
export interface PageAddress {
  readonly href: string;
  replace(address: string): void;
  navigate?(address: string): void;
  again?(task: () => void): void;
}

/** The landing an address holds, or null when its fragment holds none or a malformed one. */
export function landingOf(address: string): Landing | null {
  const hash = parsedAddress(address)?.hash ?? '';
  if (!hash.startsWith(LANDING_PREFIX)) {
    return null;
  }
  const [session, code, ...rest] = hash.slice(LANDING_PREFIX.length).split('.');
  try {
    const bytes = fromBase64url(code ?? '');
    const valid = rest.length === 0 && fromBase64url(session).length === SESSION_BYTES && bytes.length === SECRET_BYTES;
    return valid ? { session, code: bytes } : null;
  } catch {
    return null;
  }
}

/**
 * `returnPathOf` returns the starting page's path, query and fragment for a hand over from `pageUrl`, with the
 * landing's own fragment left out, or undefined for the home page and for an address that is not an http or https
 * page. A path that starts with two slashes, or a backslash after the first slash, could name another origin.
 */
export function returnPathOf(pageUrl: string): string | undefined {
  const url = parsedAddress(pageUrl);
  if (!url || !/^https?:$/.test(url.protocol)) {
    return undefined;
  }
  if (url.hash.startsWith(LANDING_PREFIX)) {
    url.hash = '';
  }
  const path = `${url.pathname}${url.search}${url.hash}`;
  if (path === '/' || !path.startsWith('/') || path.startsWith('//') || path.startsWith('/\\')) {
    return undefined;
  }
  return path;
}

/**
 * `returnUrlOf` returns the address of the starting page a landing tab is to return to for the `returnPath` the
 * hand over kept, or null when it is not a same-origin path of the current page, carries a landing's fragment, or
 * names the page the tab is already on.
 */
export function returnUrlOf(returnPath: unknown, currentHref: string): string | null {
  if (typeof returnPath !== 'string' || !returnPath.startsWith('/')
    || returnPath.startsWith('//') || returnPath.startsWith('/\\')) {
    return null;
  }
  const current = parsedAddress(currentHref);
  if (!current || !/^https?:$/.test(current.protocol)) {
    return null;
  }
  const target = parsedAddress(returnPath, current.href);
  if (!target || target.origin !== current.origin || target.hash.startsWith(LANDING_PREFIX)) {
    return null;
  }
  return target.href === withoutFragment(current.href) ? null : target.href;
}

/** Whether `targetHref` names the same document as `currentHref`, differing at most by its fragment. */
export function isSameDocument(targetHref: string, currentHref: string): boolean {
  const target = parsedAddress(targetHref);
  const current = parsedAddress(currentHref);
  return target !== null && current !== null && withoutFragment(target.href) === withoutFragment(current.href);
}

/** The address without its fragment. */
export function withoutFragment(address: string): string {
  const url = new URL(address);
  url.hash = '';
  return url.href;
}
