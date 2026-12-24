// The store manager's desk: the deletions the visitors' chats hand to the manager, who approves or refuses each one
// from the approvals page (approvals.html), in another browser. An approved deletion runs here, on the server, with a
// token this server signs for the visitor's call, so it runs whether or not the visitor's page is still open. The
// visitor may withdraw a request that waits, and a request no one answered expires at its time, which this server sets
// from the page's at most 24 hours away, as a site's server keeps its own limit. The person who asked cannot decide
// their own request, so the desk shows each person the requests of others alone. Each settled request tells the pages
// that wait for it, and a page that asks later gets the outcome at once. The requests live in the server's memory,
// standing in for a site's database.

import { randomUUID } from 'node:crypto';
import type { CosignOutcome } from '@tensorpass/aiconnect';
import { approvalTokenFor, runShopAction } from './shopActions.ts';
import type { ShopCall } from './shopActions.ts';

export const MANAGER = 'Dana, the store manager';

// Timers keep their delay in a 32 bit signed integer, so a longer wait is chained.
const MAX_TIMER_MS = 2_147_483_647;
// The longest a request waits for the manager, whatever the page asked.
const MAX_WAIT_MS = 24 * 60 * 60 * 1000;

type Status = 'waiting' | 'approved' | 'refused' | 'withdrawn' | 'expired';

export interface CosignEntry {
  id: string;
  visitor: string;
  call: ShopCall;
  expiresAt: number;
  status: Status;
  result?: string;
}

const entries = new Map<string, CosignEntry>();
const waiting = new Map<string, Set<(outcome: CosignOutcome) => void>>();

function outcomeOf(entry: CosignEntry): CosignOutcome | null {
  switch (entry.status) {
    case 'approved':
      return { status: 'approved', result: entry.result };
    case 'refused':
      return { status: 'refused' };
    case 'expired':
      return { status: 'expired' };
    default:
      return null;
  }
}

function settle(entry: CosignEntry, status: Exclude<Status, 'waiting'>, result?: string): void {
  if (entry.status !== 'waiting') {
    return;
  }
  Object.assign(entry, { status, result });
  const outcome = outcomeOf(entry);
  for (const listener of waiting.get(entry.id) ?? []) {
    if (outcome) {
      listener(outcome);
    }
  }
  waiting.delete(entry.id);
}

function expireAt(entry: CosignEntry): void {
  const remaining = entry.expiresAt - Date.now();
  if (remaining <= 0) {
    settle(entry, 'expired');
    return;
  }
  setTimeout(() => expireAt(entry), Math.min(remaining, MAX_TIMER_MS)).unref();
}

// A deletion a visitor's chat hands to the manager.
export function openRequest(visitor: string, call: ShopCall, asked: number): { id: string; approver: string } {
  const expiresAt = Math.min(Number.isFinite(asked) ? asked : 0, Date.now() + MAX_WAIT_MS);
  const entry: CosignEntry = { id: randomUUID(), visitor, call, expiresAt, status: 'waiting' };
  entries.set(entry.id, entry);
  expireAt(entry);
  return { id: entry.id, approver: MANAGER };
}

// The requests that wait for the manager, oldest first, other than the ones the person looking asked.
export function waitingRequests(looking: string): CosignEntry[] {
  return [...entries.values()].filter((entry) => entry.status === 'waiting' && entry.visitor !== looking);
}

// The manager's decision. An approved deletion runs at once with a token for the visitor's call. The person who asked
// is refused, since a second person's approval is the point of the request.
export async function decide(id: string, decision: 'approve' | 'refuse', decider: string): Promise<void> {
  const entry = entries.get(id);
  if (!entry || entry.status !== 'waiting') {
    throw new Error('This request no longer waits.');
  }
  if (entry.visitor === decider) {
    throw new Error('Another person decides a request you asked for.');
  }
  if (decision === 'refuse') {
    settle(entry, 'refused');
    return;
  }
  const result = await runShopAction(entry.visitor, entry.call, { token: approvalTokenFor(entry.visitor, entry.call) });
  settle(entry, 'approved', result);
}

// The visitor's withdrawal of a request of theirs that still waits.
export function withdraw(visitor: string, id: string): void {
  const entry = entries.get(id);
  if (!entry || entry.visitor !== visitor) {
    throw new Error('This request is not yours.');
  }
  settle(entry, 'withdrawn');
}

// Calls `listener` once the visitor's request is settled, at once when it already is, and returns the way to stop
// waiting. A withdrawn request calls nothing: the visitor's own page settled it.
export function onOutcome(visitor: string, id: string, listener: (outcome: CosignOutcome) => void): () => void {
  const entry = entries.get(id);
  if (!entry || entry.visitor !== visitor) {
    throw new Error('This request is not yours.');
  }
  const outcome = outcomeOf(entry);
  if (outcome) {
    listener(outcome);
    return () => undefined;
  }
  const listeners = waiting.get(id) ?? new Set();
  listeners.add(listener);
  waiting.set(id, listeners);
  return () => listeners.delete(listener);
}
