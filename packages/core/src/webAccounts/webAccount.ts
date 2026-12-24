// What the client needs of each account a visitor signs in to on the page: its sign in page, the trade of
// the code it sends back for a credential, the chat session that credential opens, and how the
// credential is given up at sign out.

import type { ProviderSession, ReadableParts } from '../types.ts';
import type { HttpFetch } from './openAiCompatibleSession.ts';
import type { PlanAccess } from './tensorPassPlan.ts';
import type { WebAccountId, WebAccountStore, WebCredential } from './webAccountStore.ts';

// The name of each account as the connect window and the chat show it.
export const WEB_ACCOUNT_NAMES: Record<WebAccountId, string> = { tensorpass: 'TensorPass', openrouter: 'OpenRouter' };

export interface AuthorizeRequest {
  redirectUri: string;
  state: string;
  challenge: string;
}

export interface CodeExchange {
  code: string;
  verifier: string;
  redirectUri: string;
  // Aborted when the sign in ends before the trade does, which stops its request.
  signal?: AbortSignal;
}

export type SignedOut = (refused: WebCredential) => void;

// What an account's chat session and plan read of the store: the credential of the sign in they were made for, and
// the renewal of that credential (webAccountSource.ts).
export type CredentialStore = Pick<WebAccountStore, 'read' | 'renew'>;

export interface WebAccount {
  id: WebAccountId;
  // The account's name as the connect window and the chat show it.
  name: string;
  model: string;
  authorizeUrl(request: AuthorizeRequest): string;
  exchange(request: CodeExchange): Promise<WebCredential>;
  // `onSignedOut` runs with the credential that stopped opening the account.
  session(store: CredentialStore, onSignedOut: SignedOut): ProviderSession;
  // The plan of an account that sells one, TensorPass's, for the chat's offer to subscribe.
  plan?(store: CredentialStore, onSignedOut: SignedOut): PlanAccess;
  // What the account's model reads besides text, for an account whose provider publishes it: OpenRouter's.
  reads?(): Promise<ReadableParts>;
  // The page's request carries the images of tool results, as a user message after the tool messages
  // (openAiWire.ts), to an account that takes them: OpenRouter's.
  toolImages?: boolean;
  revoke(credential: WebCredential): Promise<void>;
  // Where the visitor deletes a credential that `revoke` cannot end, for an account whose credential keeps
  // working after the sign out.
  keyPage?(credential: WebCredential): Promise<string>;
}

export interface WebAccountContext {
  fetch?: HttpFetch;
}

// A reply's JSON body, or an empty object for a body that is not a JSON object, such as `null`, a number or
// an array, so callers can read its fields without checking for one.
export async function jsonOf(response: Response): Promise<Record<string, unknown>> {
  const body: unknown = await response.json().catch(() => ({}));
  return typeof body === 'object' && body !== null && !Array.isArray(body) ? body as Record<string, unknown> : {};
}

// The reason a token endpoint gives, OAuth's `error_description` or the gateway's `error.message`.
export function replyMessage(body: Record<string, unknown>, fallback: string): string {
  const described = body.error_description;
  const nested = (body.error as { message?: unknown } | undefined)?.message;
  if (typeof described === 'string') {
    return described;
  }
  return typeof nested === 'string' ? nested : fallback;
}
