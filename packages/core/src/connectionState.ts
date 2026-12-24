// What a site sees of its connection to the visitor's AI: the wallet being looked for, missing, asked or
// connected, and, without the wallet, an account the visitor signs in to on the page or TensorPass's free answers.

import type { Dictation } from './dictation.ts';
import type { WalletFailureCode } from './failures.ts';
import type { FreeAnswersState } from './freeAnswers/freeAnswers.ts';
import type { ProviderSession, ReadableParts } from './types.ts';
import type { WalletRefusal } from './walletProvider.ts';
import type { WebAccountId } from './webAccounts/webAccountStore.ts';

// Why a web sign in did not go through: the visitor cancelled it on the provider's page, it failed, or it
// was left open longer than a sign in waits.
export interface WebSignInFailure {
  account: WebAccountId;
  reason: 'declined' | 'failed' | 'expired';
  message: string;
}

// A key the sign out could not end, which keeps working until the visitor deletes it at `url`: OpenRouter's,
// whose keys only the visitor's own account deletes.
export interface ActiveWebKey {
  account: WebAccountId;
  url: string;
}

export type ConnectionState =
  | { status: 'checking' }
  // `free` is there on a site that set its site key: the session of TensorPass's free answers and the count left, or
  // the reason they ended, after which the chat invites the visitor to sign in.
  | { status: 'noWallet'; signInFailure?: WebSignInFailure; activeKey?: ActiveWebKey; free?: FreeAnswersState }
  | { status: 'disconnected' }
  | { status: 'connecting' }
  | { status: 'signingIn'; account: WebAccountId }
  // `account` names the web account that answers; it is absent when the wallet answers. `signInId` names the sign in
  // of that account, a random id each sign in draws and its token renewals keep, so a page tells the account a visitor
  // signed in to from the one the last visitor of the tab signed out of. `reads` says what
  // the model reads besides text, when the wallet or OpenRouter's catalog says it; `dictation` is there when the
  // account transcribes the visitor's voice. `toolImages` is true when the wallet, or the page for an OpenRouter
  // account, takes images inside a tool result. `otherSource` is there when the wallet and a web account signed in on
  // the page can both answer the site: `'wallet'` while the web account answers, or the web account while the wallet
  // answers. `AiConnect.answerWith` switches between them.
  | {
    status: 'connected';
    providerName: string;
    model?: string;
    session: ProviderSession;
    account?: WebAccountId;
    signInId?: string;
    reads?: ReadableParts;
    dictation?: Dictation;
    toolImages?: boolean;
    otherSource?: 'wallet' | WebAccountId;
  }
  // `code` says what failed, which the site words for the visitor (failures.ts).
  | { status: 'error'; message: string; reason?: WalletRefusal; code?: WalletFailureCode };

export type ConnectedState = Extract<ConnectionState, { status: 'connected' }>;

/**
 * Whether the connection carries the images of tool results to a model that reads them: the wallet or the web
 * account takes them, and the model is known to read images. An older wallet, which refuses a chat whose tool
 * message holds parts, and a model whose reading is unknown get none.
 */
export function takesToolImages(state: ConnectionState): boolean {
  return state.status === 'connected' && state.toolImages === true && state.reads?.image === true;
}

// What TensorPass's free answers read: text only, since the free source that answers is not known ahead.
const FREE_READS: ReadableParts = { image: false, pdf: false };

/**
 * The connection a question goes out on: the connected wallet or web account, or, with neither, TensorPass's free
 * answers while the site has some left for the visitor. Null when nothing answers the page.
 */
export function answeringState(state: ConnectionState): ConnectedState | null {
  if (state.status === 'connected') {
    return state;
  }
  const session = state.status === 'noWallet' ? state.free?.session : undefined;
  return session
    ? { status: 'connected', providerName: 'TensorPass', model: session.model, session, account: 'tensorpass',
      reads: FREE_READS }
    : null;
}
