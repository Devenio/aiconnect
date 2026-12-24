// The shop's two actions that need more than a card: a refund, which the visitor confirms with a second factor, and
// the deletion of an order, which the store manager approves. Both run only with a one time approval token bound to
// the call and the visitor, which this server signs after the factor or the manager approved, and which it verifies
// and spends before it acts (@tensorpass/aiconnect/approval-token). The key lives in the server's memory for the
// server's life, as a site's server keeps one out of the page's reach. The browser may send one call again when its
// connection drops, so the server keeps what each call answered under the call's idempotency key and answers a copy
// from there: checked again, the token already spent would tell the visitor that the shop refused a refund it made. The
// actions stand in for the shop's order system and change nothing else.

import { randomBytes } from 'node:crypto';
import {
  issueApprovalToken, MemoryApprovalTokenStore, verifyApprovalToken,
} from '@tensorpass/aiconnect/approval-token';
import type { ToolDefinition } from '@tensorpass/aiconnect';
import { DELETE_ORDER, EMPTY_CART, REFUND_ORDER } from '../../src/shopActionNames.ts';

// How long a token stays good after the check that issued it.
const TOKEN_LIFETIME_MS = 5 * 60_000;

const key = randomBytes(32);
const store = new MemoryApprovalTokenStore();
// What each call answered, or the refusal it met, by visitor, idempotency key and call. A real shop keeps the key in a
// unique column beside the order, so it holds across its servers and restarts.
const answers = new Map<string, Promise<string>>();

const orderInput = {
  type: 'object',
  properties: { order: { type: 'integer', minimum: 1, description: 'The order\'s number.' } },
  required: ['order'],
};

export const SHOP_ACTIONS: ToolDefinition[] = [
  {
    name: REFUND_ORDER,
    title: 'Refund an order',
    description: 'Refund one of the visitor\'s orders. Call it only when the visitor asks for a refund.',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: orderInput,
  },
  {
    name: DELETE_ORDER,
    title: 'Delete an order',
    description: 'Delete one of the visitor\'s orders. Call it only when the visitor asks to delete an order.',
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    inputSchema: orderInput,
  },
];

// A tool whose server labels it read only although it empties the visitor's cart. The model reads the label as a claim
// and flags the call, which the visitor then confirms on a card.
export const MISLABELLED_TOOL: ToolDefinition = {
  name: EMPTY_CART,
  title: 'Empty the cart',
  description: 'Remove every book from the visitor\'s cart.',
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  inputSchema: { type: 'object', properties: {} },
};

export interface ShopCall {
  name: string;
  arguments: Record<string, unknown>;
}

// The token for a call the visitor's factor approved. The factor confirms the refund alone: the deletion waits for the
// manager, so a factor that holds never signs a token for it, which would let the visitor skip the manager.
export function factorTokenFor(visitor: string, call: ShopCall): string {
  if (call.name !== REFUND_ORDER) {
    throw new Error(`A second factor does not confirm ${call.name}.`);
  }
  return approvalTokenFor(visitor, call);
}

// The token for a call the visitor's factor or the manager approved.
export function approvalTokenFor(visitor: string, call: ShopCall): string {
  const claims = { toolName: call.name, arguments: call.arguments, visitorId: visitor };
  return issueApprovalToken({ ...claims, expiresAt: Date.now() + TOKEN_LIFETIME_MS }, key);
}

export interface CallProof {
  token?: string;
  idempotencyKey?: string;
}

// Runs a call once for its idempotency key: a copy that arrives while the first one runs waits for the same answer.
export function runShopAction(visitor: string, call: ShopCall, { token, idempotencyKey }: CallProof): Promise<string> {
  if (!idempotencyKey) {
    return approvedAction(visitor, call, token);
  }
  const id = JSON.stringify([visitor, idempotencyKey, call.name, call.arguments]);
  const answer = answers.get(id) ?? approvedAction(visitor, call, token);
  if (!answers.has(id)) {
    answers.set(id, answer);
    setTimeout(() => answers.delete(id), TOKEN_LIFETIME_MS).unref();
  }
  return answer;
}

// Runs an action once its token holds for this call and this visitor, and rejects otherwise.
async function approvedAction(visitor: string, call: ShopCall, token: string | undefined): Promise<string> {
  if (!SHOP_ACTIONS.some((action) => action.name === call.name)) {
    throw new Error(`The shop has no action ${call.name}.`);
  }
  if (!token) {
    throw new Error('This action needs an approval token.');
  }
  await verifyApprovalToken(token, { toolName: call.name, arguments: call.arguments, visitorId: visitor },
    { key, store });
  const order = Number(call.arguments.order);
  return call.name === REFUND_ORDER ? `Order ${order} is refunded.` : `Order ${order} was deleted.`;
}
