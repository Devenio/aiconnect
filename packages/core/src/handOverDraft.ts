// The question a visitor sent before connecting, carried when another iPhone browser hands the page over to
// Safari, so it comes back in Safari as a draft in the question box, and when Android hands the page over through
// the TensorPass app, so it comes back on the page the visitor started on (localConnection/localSession.ts). The
// visitor sends the draft, since anyone can write such an address and the page cannot tell it from a hand over.
// The question rides in the fragment of the `x-safari-https://` address, which Safari keeps in the browser and
// leaves out of its request to the site's server. The app link goes without it: when AI Wallet is missing, that
// link opens the page tensorpass.app/open with the page's whole address in its query, which the server and its
// logs would receive. A page that already has a fragment keeps it and hands over without the question, since
// anchors and hash routers read the fragment. A question whose encoded form passes `DRAFT_MAX_BYTES` stays
// behind whole, since a cut could split a character in two.

import { parsedAddress } from './address.ts';
import { safariLink } from './walletRoute.ts';
import type { WalletRoute } from './walletRoute.ts';

const DRAFT_KEY = 'aiconnect-draft';
const DRAFT_PREFIX = `#${DRAFT_KEY}=`;
// The longest encoded question the hand over carries: about 4,000 Latin letters, or 450 Chinese characters,
// whose UTF-8 bytes take nine encoded characters each.
export const DRAFT_MAX_BYTES = 4096;

/**
 * `carriedDraftOf` returns `question` trimmed, or null when it is empty or its encoded form passes
 * `DRAFT_MAX_BYTES`. Both hand overs carry the question whole, since a cut could split a character in two.
 */
export function carriedDraftOf(question: string): string | null {
  const text = question.trim();
  return !text || encodeURIComponent(text).length > DRAFT_MAX_BYTES ? null : text;
}

/**
 * `pageWithDraft` returns the page's address with `question` in its fragment, or null when the question is
 * empty, when its encoded form passes `DRAFT_MAX_BYTES`, or when the address is not an http or https page
 * without a fragment.
 */
export function pageWithDraft(pageUrl: string, question: string): string | null {
  const text = carriedDraftOf(question);
  const url = parsedAddress(pageUrl);
  if (!text || !url || !/^https?:$/.test(url.protocol) || url.hash || pageUrl.includes('#')) {
    return null;
  }
  return `${pageUrl}${DRAFT_PREFIX}${encodeURIComponent(text)}`;
}

/**
 * `draftOfPage` returns the question a hand over left in the fragment of `pageUrl`, or null when the fragment
 * holds no such question, holds one past `DRAFT_MAX_BYTES`, or does not decode.
 */
export function draftOfPage(pageUrl: string): string | null {
  const hash = parsedAddress(pageUrl)?.hash ?? '';
  const encoded = hash.startsWith(DRAFT_PREFIX) ? hash.slice(DRAFT_PREFIX.length) : '';
  if (!encoded || encoded.length > DRAFT_MAX_BYTES) {
    return null;
  }
  try {
    return decodeURIComponent(encoded).trim() || null;
  } catch {
    return null;
  }
}

/**
 * `routeWithDraft` returns the route whose Safari link carries `question`, for another iPhone browser that
 * hands the page over. Every other route, and a question `pageWithDraft` does not carry, keep the route as is.
 */
export function routeWithDraft(route: WalletRoute, pageUrl: string, question: string): WalletRoute {
  if (route.kind !== 'iphoneBrowser' || !route.safariUrl) {
    return route;
  }
  const page = pageWithDraft(pageUrl, question);
  return page ? { ...route, safariUrl: safariLink(page) } : route;
}

interface DraftPage {
  location: { href: string };
  history: Pick<History, 'replaceState' | 'state'>;
}

/**
 * `takeDraft` returns the question in the page's fragment and removes the fragment from the address, so a
 * reload or a shared link does not bring it back.
 */
export function takeDraft({ location, history }: DraftPage): string | null {
  const draft = draftOfPage(location.href);
  if (draft) {
    const url = new URL(location.href);
    url.hash = '';
    history.replaceState(history.state, '', url.href.replace(/#$/, ''));
  }
  return draft;
}
