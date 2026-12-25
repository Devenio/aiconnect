// The tab's session with the TensorPass app on Android, and the intent address that hands it over. The page
// makes a session id of 16 random bytes and an ECDH P-256 key pair, keeps them in `sessionStorage` for the tab
// as the protocol asks, and opens the app with the page's address, the id, its public key and the id of the
// site's origin binding, which the page makes at its first hand over (originBinding.ts). A page that reloads takes
// the session back from the tab's storage and connects again while the app keeps it.
// Another app on the phone can send the app the same intent with a key of its own, so the app trusts the session
// only once a page proves the site's origin. A page without a binding the app knows gets a one time code through
// the browser: the app opens the site's home page with `#tensorpass-bind=<session id>.<code>`, which only a page
// loaded at that origin in the browser reads (landing.ts). That page is a Custom Tab over the app or another tab,
// so the hand over also leaves the session in the site's `localStorage` for 5 minutes, where the landing page
// takes it with the code. Beside the session, the hand over leaves the starting page's path and the visitor's
// question there too, so the landing page returns the tab to that page and restores the question as a draft
// (localConnection.ts, handOverDraft.ts). The handed over copies keep both for 5 minutes and are pruned on the
// page's start and on the store's next write; the restored draft in the tab's storage keeps the same lifetime.
// Storage holds strings only, so the private key goes there as its JWK; the page itself uses it as a key it
// cannot read back (see frameCipher.ts).

import { carriedDraftOf } from '../handOverDraft.ts';
import { createPageKeys, fromBase64url, importPrivateKey, publicPointOf, randomBytes, SECRET_BYTES, SESSION_BYTES,
  toBase64url } from './frameCipher.ts';
import type { Landing } from './landing.ts';

const STORAGE_KEY = 'tensorpass.localConnection';
const HANDED_KEY = 'tensorpass.localConnection.handed';
const DRAFT_STORAGE_KEY = 'tensorpass.localConnection.draft';
const APP_PACKAGE = 'app.tensorpass.aiwallet';
// The app ends a session no page connects to for 5 minutes, after its hand over or after its socket closed.
export const SESSION_LIFETIME_MS = 5 * 60_000;

export interface LocalSession {
  // The id in base64url, as the address and the socket's query carry it, and its bytes, the HKDF salt.
  id: string;
  idBytes: Uint8Array<ArrayBuffer>;
  // The page's public key in base64url, its raw uncompressed point.
  publicKey: string;
  privateKey: CryptoKey;
  // The one time code of the landing that brought the session to this tab, until the app took it.
  code: Uint8Array<ArrayBuffer> | null;
}

/** The starting page's path and the visitor's question a hand over keeps for the landing page. */
export interface HandOverContext {
  returnPath?: string;
  draft?: string;
}

interface StoredSession {
  id: string;
  key: string;
  jwk: JsonWebKey;
  // When the app last showed it kept the session: its hand over, or the last time a socket was open.
  alive: number;
  code?: string;
  returnPath?: string;
  draft?: string;
}

/**
 * The address that opens the TensorPass app with this tab's session and the id of the site's origin binding, or
 * Google Play when the app is missing.
 */
export function handOverAddress(
  pageUrl: string, session: Pick<LocalSession, 'id' | 'publicKey'>, binding: string,
): string {
  const query = `url=${encodeURIComponent(pageUrl)}&session=${session.id}&key=${session.publicKey}&binding=${binding}`;
  return `intent://tensorpass.app/open?${query}#Intent;scheme=https;package=${APP_PACKAGE};end`;
}

function isStored(stored: Partial<StoredSession> | null): stored is StoredSession {
  const code = stored?.code === undefined
    || (typeof stored.code === 'string' && fromBase64url(stored.code).length === SECRET_BYTES);
  return typeof stored?.id === 'string' && fromBase64url(stored.id).length === SESSION_BYTES
    && publicPointOf(stored.key) !== null && typeof stored.jwk === 'object' && typeof stored.alive === 'number'
    && code;
}

/** The session stored as JSON, or null for anything else. */
function storedOf(text: string | null): StoredSession | null {
  if (!text) {
    return null;
  }
  try {
    const stored = JSON.parse(text) as Partial<StoredSession> | null;
    return isStored(stored) ? stored : null;
  } catch {
    return null;
  }
}

/** The handed over copy of a stored session, with the return path and draft of the latest hand over. */
function handedCopy(stored: StoredSession, now: number, context?: HandOverContext): StoredSession {
  return {
    id: stored.id, key: stored.key, jwk: stored.jwk, alive: now,
    ...(context?.returnPath ? { returnPath: context.returnPath } : {}),
    ...(context?.draft ? { draft: context.draft } : {}),
  };
}

/** The sessions handed over less than a session's lifetime ago, by id, each one valid. */
function handedOf(text: string | null, now: number): Record<string, StoredSession> {
  try {
    const all = Object.values(JSON.parse(text ?? '{}') as Record<string, Partial<StoredSession> | null>);
    const valid = all.filter((handed): handed is StoredSession => isStored(handed)
      && now - handed.alive <= SESSION_LIFETIME_MS);
    return Object.fromEntries(valid.map((handed) => [handed.id, handed]));
  } catch {
    return {};
  }
}

/**
 * The tab's session in its storage, and the sessions handed over in the site's storage, injected so the tests give
 * their own. A browser that blocks the site's storage gives none, and its tab hands over sessions no landing takes.
 */
export class SessionStore {
  private readonly storage: Storage;
  private readonly siteStorage: Storage | null;

  constructor(storage: Storage, siteStorage: Storage | null) {
    this.storage = storage;
    this.siteStorage = siteStorage;
  }

  /** The session this tab holds, or null; a stored session that cannot be read is forgotten. */
  async load(): Promise<LocalSession | null> {
    const text = this.storage.getItem(STORAGE_KEY);
    if (!text) {
      return null;
    }
    const stored = storedOf(text);
    if (!stored) {
      this.forget();
      return null;
    }
    try {
      const privateKey = await importPrivateKey(stored.jwk);
      const code = stored.code ? fromBase64url(stored.code) : null;
      return { id: stored.id, idBytes: fromBase64url(stored.id), publicKey: stored.key, privateKey, code };
    } catch {
      this.forget();
      return null;
    }
  }

  /**
   * A new session for a hand over, in place of any session the tab held, with the landing page's return path and
   * draft when the hand over gave them.
   */
  async create(now: number, context?: HandOverContext): Promise<LocalSession> {
    const idBytes = randomBytes(SESSION_BYTES);
    const { keys, privateJwk } = await createPageKeys();
    const session: LocalSession = {
      id: toBase64url(idBytes), idBytes, publicKey: toBase64url(keys.publicKey), privateKey: keys.privateKey,
      code: null,
    };
    const stored: StoredSession = { id: session.id, key: session.publicKey, jwk: privateJwk, alive: now };
    this.storage.setItem(STORAGE_KEY, JSON.stringify(stored));
    this.writeHanded(now, (all) => ({ ...all, [session.id]: handedCopy(stored, now, context) }));
    return session;
  }

  /**
   * Rewrites the handed over copy of a session the tab still awaits, with the return path and draft of the latest
   * tap and the session's fields from the tab's storage.
   */
  refreshHanded(id: string, now: number, context?: HandOverContext): void {
    const stored = storedOf(this.storage.getItem(STORAGE_KEY));
    if (!stored || stored.id !== id) {
      return;
    }
    this.writeHanded(now, (all) => ({ ...all, [id]: handedCopy(stored, now, context) }));
  }

  /**
   * Takes the session a landing names into this tab, with the landing's code, and returns the return path and
   * draft the hand over kept for it, or null when the site held no such session.
   */
  adopt(landing: Landing, now: number): HandOverContext | null {
    const handed = this.siteStorage ? handedOf(this.siteStorage.getItem(HANDED_KEY), now)[landing.session] : null;
    if (!handed) {
      return null;
    }
    this.forgetHanded(handed.id, now);
    const stored: StoredSession = {
      id: handed.id, key: handed.key, jwk: handed.jwk, alive: now, code: toBase64url(landing.code),
    };
    this.storage.setItem(STORAGE_KEY, JSON.stringify(stored));
    const draft = typeof handed.draft === 'string' ? carriedDraftOf(handed.draft) ?? undefined : undefined;
    if (draft) {
      this.storage.setItem(DRAFT_STORAGE_KEY, JSON.stringify({ text: draft, at: now }));
    }
    const returnPath = typeof handed.returnPath === 'string' ? handed.returnPath : undefined;
    return { ...(returnPath ? { returnPath } : {}), ...(draft ? { draft } : {}) };
  }

  /**
   * The draft a landing restored to this tab, once, or null when there is none or its 5 minutes have passed; the
   * stored draft goes either way.
   */
  takeDraft(now: number): string | null {
    const stored = this.storage.getItem(DRAFT_STORAGE_KEY);
    if (stored === null) {
      return null;
    }
    this.storage.removeItem(DRAFT_STORAGE_KEY);
    try {
      const parsed = JSON.parse(stored) as { text?: unknown; at?: unknown } | null;
      if (!parsed || typeof parsed.text !== 'string' || typeof parsed.at !== 'number'
        || now - parsed.at > SESSION_LIFETIME_MS) {
        return null;
      }
      return carriedDraftOf(parsed.text);
    } catch {
      return null;
    }
  }

  /** Drops the hand overs whose lifetime has passed from the site's storage. */
  pruneHanded(now: number): void {
    if (this.siteStorage && this.siteStorage.getItem(HANDED_KEY) !== null) {
      this.writeHanded(now, (all) => all);
    }
  }

  /**
   * The app took the session: a landing's code is spent, the session goes on with the site's origin binding, and
   * the copy the hand over left for a landing goes.
   */
  connected(now: number): void {
    const stored = storedOf(this.storage.getItem(STORAGE_KEY));
    if (!stored) {
      return;
    }
    this.storage.setItem(STORAGE_KEY, JSON.stringify({ ...stored, alive: now, code: undefined }));
    this.forgetHanded(stored.id, now);
  }

  markAlive(now: number): void {
    const stored = storedOf(this.storage.getItem(STORAGE_KEY));
    if (stored) {
      this.storage.setItem(STORAGE_KEY, JSON.stringify({ ...stored, alive: now }));
    }
  }

  /** Forgets a session the app no longer keeps: no app answered, and it showed no life for the session's span. */
  forgetEnded(now: number): void {
    const stored = storedOf(this.storage.getItem(STORAGE_KEY));
    if (stored && now - stored.alive > SESSION_LIFETIME_MS) {
      this.forget();
    }
  }

  private forget(): void {
    this.storage.removeItem(STORAGE_KEY);
  }

  private forgetHanded(id: string, now: number): void {
    this.writeHanded(now, (all) => {
      const left = { ...all };
      delete left[id];
      return left;
    });
  }

  // Rewrites the sessions handed over, those past their lifetime left out.
  private writeHanded(now: number, change: (handed: Record<string, StoredSession>) => Record<string, StoredSession>):
  void {
    if (!this.siteStorage) {
      return;
    }
    const handed = change(handedOf(this.siteStorage.getItem(HANDED_KEY), now));
    if (Object.keys(handed).length === 0) {
      this.siteStorage.removeItem(HANDED_KEY);
    } else {
      this.siteStorage.setItem(HANDED_KEY, JSON.stringify(handed));
    }
  }
}
