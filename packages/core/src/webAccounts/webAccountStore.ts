// Where a web account's credential lives: the site's own localStorage, for this origin only, under one
// key. Every script of the site's pages can read it, which the AI Wallet's accounts are kept from: the
// wallet holds those in the extension. Signing out removes it. A browser that refuses storage, such as a
// private window with storage blocked, keeps the credential for the page's life only. A storage that reads but
// refuses a write, as a full one does, keeps what it held: the page reads the credential it could not write while the
// storage still holds the text that credential was to replace, and reads the storage again once another tab changed
// it, so a sign out in another tab still ends the sign in on this page. Beside the credential, under its own
// key, the store keeps whether the visitor picked the web account to answer the site while the wallet can answer
// it too (client.ts), and signing out forgets that choice with the credential.
//
// The credential is stored with the id of the sign in that stored it, a random token that tells one sign in from the
// next one to the same account, which the conversations a tab keeps are written with (savedConversation.ts of the
// React package). It derives from no key or token, so it reveals nothing of the credential. A TensorPass renewal keeps
// it, and each new sign in draws another. A credential stored before sign ins had an id gets one the first time a page
// reads it, written back so every tab reads the same one. Where the storage refuses that write, the page keeps the id
// for itself.

import { randomToken } from './pkce.ts';

export type WebAccountId = 'tensorpass' | 'openrouter';

// An OpenRouter key bound to the visitor's own credits.
export interface OpenRouterCredential {
  account: 'openrouter';
  key: string;
}

// A TensorPass plan token of a few minutes, its refresh token, and when the access token ends, in epoch
// milliseconds.
export interface TensorPassCredential {
  account: 'tensorpass';
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
}

export type WebCredential = OpenRouterCredential | TensorPassCredential;

// A credential as the store holds it: with the id of the sign in that stored it, which a credential stored before
// sign ins had an id lacks until it is read.
interface Held {
  credential: WebCredential;
  signInId?: string;
}

export interface KeyValueStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export const WEB_ACCOUNT_KEY = 'aiconnect:web-account';
export const WEB_CHOICE_KEY = 'aiconnect:answers-with';
const WEB_CHOICE = 'web';

const isText = (value: unknown): value is string => typeof value === 'string' && value.length > 0;

function credentialOf(value: unknown): WebCredential | null {
  const held = value as Record<string, unknown> | null;
  if (held?.account === 'openrouter' && isText(held.key)) {
    return { account: 'openrouter', key: held.key };
  }
  if (held?.account === 'tensorpass' && isText(held.accessToken) && isText(held.refreshToken)
    && typeof held.expiresAt === 'number') {
    return {
      account: 'tensorpass', accessToken: held.accessToken, refreshToken: held.refreshToken, expiresAt: held.expiresAt,
    };
  }
  return null;
}

// What tells one sign in from another: an OpenRouter key, or a TensorPass refresh token, which each renewal
// replaces.
function identityOf(credential: WebCredential): string {
  return credential.account === 'openrouter' ? `openrouter:${credential.key}` : `tensorpass:${credential.refreshToken}`;
}

function parsed(raw: string): Held | null {
  try {
    const value: unknown = JSON.parse(raw);
    const credential = credentialOf(value);
    const { signInId } = value as { signInId?: unknown };
    return credential && { credential, ...(isText(signInId) ? { signInId } : {}) };
  } catch {
    return null;
  }
}

// The id of a new sign in: 16 random bytes.
const newSignInId = () => randomToken(16);

// Reading `localStorage` itself throws where the browser blocks storage. A server render has none.
function pageStorage(): KeyValueStorage | null {
  if (typeof window === 'undefined') {
    return null;
  }
  try {
    return window.localStorage ?? null;
  } catch {
    return null;
  }
}

export class WebAccountStore {
  private memory: Held | null = null;
  private memoryChosen = false;
  // memoryOnly turns on once the browser refuses to read the storage, and the credential then lives in this page alone.
  private memoryOnly: boolean;
  private readonly storage: KeyValueStorage | null;
  // unsaved holds the credential the storage refused to write, with the text the storage held then under its key.
  private unsaved: { held: Held; over: string | null } | null = null;

  constructor(storage: KeyValueStorage | null = pageStorage()) {
    this.storage = storage;
    this.memoryOnly = !storage;
  }

  read(): WebCredential | null {
    return this.held()?.credential ?? null;
  }

  // The id of the sign in that stored the credential, or null with none. A credential stored before sign ins had an
  // id gets one now, which every later read gives.
  signInId(): string | null {
    const held = this.held();
    if (!held) {
      return null;
    }
    if (held.signInId) {
      return held.signInId;
    }
    const signInId = newSignInId();
    this.write({ credential: held.credential, signInId });
    return signInId;
  }

  // Stores the credential of a new sign in, under an id of its own.
  save(credential: WebCredential): void {
    this.write({ credential, signInId: newSignInId() });
  }

  // Stores the renewed credential of the sign in held, under that sign in's id.
  renew(credential: WebCredential): void {
    this.write({ credential, signInId: this.signInId() ?? newSignInId() });
  }

  private held(): Held | null {
    const text = this.storedText();
    if (text === undefined) {
      return this.memory;
    }
    if (this.unsaved?.over === text) {
      return this.unsaved.held;
    }
    this.unsaved = null;
    return text ? parsed(text) : null;
  }

  // storedText returns the text the storage holds under the credential's key. It returns undefined while the credential
  // lives in this page alone, which happens with no storage and once the browser refused to read it.
  private storedText(): string | null | undefined {
    if (this.memoryOnly || !this.storage) {
      return undefined;
    }
    try {
      return this.storage.getItem(WEB_ACCOUNT_KEY);
    } catch {
      this.memoryOnly = true;
      return undefined;
    }
  }

  // A write the storage refuses, as a full storage does, leaves the storage as it was, and the page goes on reading it
  // (`held`).
  private write(held: Held): void {
    this.memory = held;
    this.unsaved = null;
    if (this.memoryOnly || !this.storage) {
      return;
    }
    try {
      this.storage.setItem(WEB_ACCOUNT_KEY, JSON.stringify({ ...held.credential, signInId: held.signInId }));
    } catch {
      const over = this.storedText();
      this.unsaved = over === undefined ? null : { held, over };
    }
  }

  forget(): void {
    this.memory = null;
    this.unsaved = null;
    this.choose(false);
    try {
      this.storage?.removeItem(WEB_ACCOUNT_KEY);
    } catch {
      // Nothing was stored.
    }
  }

  // Whether the visitor picked the web account over the wallet for this site.
  chosen(): boolean {
    if (this.memoryOnly || !this.storage) {
      return this.memoryChosen;
    }
    try {
      return this.storage.getItem(WEB_CHOICE_KEY) === WEB_CHOICE;
    } catch {
      return this.memoryChosen;
    }
  }

  // Keeps the choice of the web account, or forgets it, which leaves the wallet to answer.
  choose(web: boolean): void {
    this.memoryChosen = web;
    if (this.memoryOnly || !this.storage) {
      return;
    }
    try {
      if (web) {
        this.storage.setItem(WEB_CHOICE_KEY, WEB_CHOICE);
      } else {
        this.storage.removeItem(WEB_CHOICE_KEY);
      }
    } catch {
      // The choice holds for the page's life.
    }
  }

  // Forgets the credential a provider refused while it is still the one stored. Every tab of the site
  // shares the entry, so another tab may have renewed it or signed in to another account since this page
  // read it, and that credential stays.
  forgetRefused(refused: WebCredential): void {
    const held = this.read();
    if (held && identityOf(held) === identityOf(refused)) {
      this.forget();
    }
  }
}
