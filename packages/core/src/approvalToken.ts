// One time approval tokens for a write a visitor confirmed with a second factor or a second person. A site's
// server signs a token only after that check, and the tool's endpoint verifies it before the write. The token
// binds the tool's name, a canonical hash of its arguments, the visitor's identity and an expiry, so one for one
// call cannot approve another. Its random id also tells apart two identical calls approved in the same millisecond.
// Verification compares the signature in constant time and spends the token in the store, so a second call with it
// is refused. This entry runs on Node with no dependency outside Node's `crypto`.

import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { ApprovalTokenStore } from './approvalTokenStore.ts';

export { APPROVAL_TOKEN_META } from './approvalTokenMeta.ts';
export { IDEMPOTENCY_KEY_META } from './idempotencyKeyMeta.ts';
export { MemoryApprovalTokenStore } from './approvalTokenStore.ts';
export type { ApprovalTokenStore, MemoryApprovalTokenStoreOptions } from './approvalTokenStore.ts';

/** A key only the site's server holds; a string is signed as its UTF-8 bytes. */
export type ApprovalTokenKey = string | Uint8Array;

/** The reason a token was refused, for the endpoint to log without reading the token's words. */
export type ApprovalRefusal = 'arguments' | 'expired' | 'malformed' | 'replayed' | 'signature' | 'tool' | 'visitor';

/** The refusal a verifier throws, with the reason a site can log or show in its own words. */
export class ApprovalTokenError extends Error {
  readonly reason: ApprovalRefusal;

  constructor(reason: ApprovalRefusal) {
    super(`The approval token was refused: ${reason}`);
    this.name = 'ApprovalTokenError';
    this.reason = reason;
  }
}

/** The call the site's server approved, as the token binds it. */
export interface ApprovalClaims {
  toolName: string;
  arguments: unknown;
  visitorId: string;
  /** Epoch milliseconds at which the token stops being valid. */
  expiresAt: number;
}

/** The call the endpoint is being asked to run; each field must match the token. */
export interface ApprovalTarget {
  toolName: string;
  arguments: unknown;
  visitorId: string;
}

/** What an endpoint learns from a token it has verified and spent. */
export interface VerifiedApproval {
  toolName: string;
  argumentsHash: string;
  visitorId: string;
  expiresAt: number;
}

export interface ApprovalVerifierOptions {
  key: ApprovalTokenKey;
  store: ApprovalTokenStore;
  /** The clock, overridable in tests. */
  now?: () => number;
}

const TOKEN_PREFIX = 'v1';
// The shortest key the token takes: 32 bytes, the size of the HMAC-SHA256 output, as RFC 2104 advises at least.
export const MIN_KEY_BYTES = 32;
// The longest a token may stay good after it is issued. A token approves one write the visitor or the second person
// just confirmed, which the page or the site's server runs within minutes, so an hour leaves room for a slow network
// and keeps a leaked token useless soon after.
export const MAX_TOKEN_LIFETIME_MS = 60 * 60 * 1000;
const MAX_ARGUMENT_DEPTH = 64;
const MAX_DATA_CHARS = 8192;
const SIGNATURE_BYTES = 32;
const JTI_BYTES = 16;
const BASE64URL = /^[A-Za-z0-9_-]+$/;
const PAYLOAD_KEYS = 'args,exp,jti,tool,v,visitor';
const HASH = /^[0-9a-f]{64}$/;
// Sixteen bytes are twenty two base64url characters without padding.
const JTI = /^[A-Za-z0-9_-]{22}$/;

interface Payload {
  v: 1;
  tool: string;
  args: string;
  visitor: string;
  exp: number;
  jti: string;
}

function refusal(reason: ApprovalRefusal): ApprovalTokenError {
  return new ApprovalTokenError(reason);
}

function jsonText(value: unknown): string {
  const text = JSON.stringify(value);
  return text === undefined ? 'null' : text;
}

// Object keys are sorted at every depth and array order is kept, so a site and the endpoint that read the same
// arguments in a different key order sign and check the same hash. Values JSON cannot carry, cycles and deep
// nesting are refused instead of being silently left out of the hash.
function canonical(value: unknown, seen: WeakSet<object>, depth: number): string {
  if (depth > MAX_ARGUMENT_DEPTH) {
    throw new Error('The arguments nest too deeply to hash');
  }
  if (value === null) {
    return 'null';
  }
  if (typeof value === 'string' || typeof value === 'number') {
    if (typeof value === 'number' && !Number.isFinite(value)) {
      throw new Error('The arguments hold a number JSON cannot carry');
    }
    return jsonText(value);
  }
  if (typeof value === 'boolean') {
    return value ? 'true' : 'false';
  }
  if (typeof value !== 'object' || seen.has(value)) {
    throw new Error('The arguments hold a value JSON cannot carry');
  }
  seen.add(value);
  if (Array.isArray(value)) {
    // Index the array rather than mapping it: a hole reads as undefined and is refused like a written undefined.
    const items: string[] = [];
    for (let i = 0; i < value.length; i += 1) {
      items.push(canonical(value[i], seen, depth + 1));
    }
    seen.delete(value);
    return `[${items.join(',')}]`;
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    throw new Error('The arguments hold an object that is not plain JSON');
  }
  const entries = Object.keys(value).sort().map((key) => {
    const member = (value as Record<string, unknown>)[key];
    return `${jsonText(key)}:${canonical(member, seen, depth + 1)}`;
  });
  seen.delete(value);
  return `{${entries.join(',')}}`;
}

/** The hash a token binds for a call's arguments. */
export function hashArguments(args: unknown): string {
  return createHash('sha256').update(canonical(args, new WeakSet(), 0)).digest('hex');
}

function requireKey(key: ApprovalTokenKey): void {
  const bytes = typeof key === 'string' ? Buffer.byteLength(key, 'utf8') : key.byteLength;
  if (bytes < MIN_KEY_BYTES) {
    throw new Error(`An approval token needs a key of at least ${MIN_KEY_BYTES} bytes only the site's server holds, `
      + 'such as randomBytes(32)');
  }
}

function requireClaims(claims: ApprovalClaims, now: number): void {
  if (typeof claims.toolName !== 'string' || claims.toolName.length === 0
    || typeof claims.visitorId !== 'string' || claims.visitorId.length === 0
    || !Number.isSafeInteger(claims.expiresAt) || claims.expiresAt <= now) {
    throw new Error('An approval token needs a tool, a visitor and a future expiry in milliseconds');
  }
  if (claims.expiresAt - now > MAX_TOKEN_LIFETIME_MS) {
    throw new Error(`An approval token's expiry is at most ${MAX_TOKEN_LIFETIME_MS / 60_000} minutes away`);
  }
}

export interface ApprovalIssuerOptions {
  /** The clock, overridable in tests. */
  now?: () => number;
}

/**
 * The token the site's server gives the page after a factor or a second person approved the call, good for at most
 * an hour. The signature
 * covers the version and the payload text as they travel, so the verifier need not trust a re-encoding of the JSON
 * it reads. Each token has its own random id, so approving the same call twice still gives two spendable tokens.
 */
export function issueApprovalToken(
  claims: ApprovalClaims, key: ApprovalTokenKey, options: ApprovalIssuerOptions = {},
): string {
  requireKey(key);
  requireClaims(claims, options.now?.() ?? Date.now());
  const payload: Payload = {
    v: 1,
    tool: claims.toolName,
    args: hashArguments(claims.arguments),
    visitor: claims.visitorId,
    exp: claims.expiresAt,
    jti: randomBytes(JTI_BYTES).toString('base64url'),
  };
  const data = Buffer.from(canonical(payload, new WeakSet(), 0), 'utf8').toString('base64url');
  const signature = createHmac('sha256', key).update(`${TOKEN_PREFIX}.${data}`).digest('base64url');
  return `${TOKEN_PREFIX}.${data}.${signature}`;
}

function decode(text: string): Buffer {
  if (text.length === 0 || text.length > MAX_DATA_CHARS || !BASE64URL.test(text)) {
    throw refusal('malformed');
  }
  const bytes = Buffer.from(text, 'base64url');
  if (bytes.toString('base64url') !== text) {
    throw refusal('malformed');
  }
  return bytes;
}

function payloadOf(bytes: Buffer): Payload {
  let raw: unknown;
  try {
    raw = JSON.parse(bytes.toString('utf8'));
  } catch {
    throw refusal('malformed');
  }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw refusal('malformed');
  }
  const fields = raw as Record<string, unknown>;
  if (Object.keys(fields).sort().join(',') !== PAYLOAD_KEYS
    || fields.v !== 1
    || typeof fields.tool !== 'string' || fields.tool.length === 0
    || typeof fields.args !== 'string' || !HASH.test(fields.args)
    || typeof fields.visitor !== 'string' || fields.visitor.length === 0
    || typeof fields.exp !== 'number' || !Number.isSafeInteger(fields.exp) || fields.exp <= 0
    || typeof fields.jti !== 'string' || !JTI.test(fields.jti)) {
    throw refusal('malformed');
  }
  return { v: 1, tool: fields.tool, args: fields.args, visitor: fields.visitor, exp: fields.exp, jti: fields.jti };
}

/**
 * Verifies a token before a write, then spends it in `store` so a second call with it is refused. A token that
 * fails an earlier check is not spent, so one wrong call cannot burn a right one.
 */
export async function verifyApprovalToken(
  token: string, target: ApprovalTarget, options: ApprovalVerifierOptions,
): Promise<VerifiedApproval> {
  requireKey(options.key);
  // The token comes from the call's `_meta`, which a call sent without the factor leaves without one.
  if (typeof token !== 'string') {
    throw refusal('malformed');
  }
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== TOKEN_PREFIX) {
    throw refusal('malformed');
  }
  // Both segments are checked as base64url of a bounded length before the key is used on either of them: an
  // oversized or wrongly spelled token is malformed, however its signature would have turned out.
  const dataBytes = decode(parts[1]);
  const given = decode(parts[2]);
  if (given.length !== SIGNATURE_BYTES) {
    throw refusal('signature');
  }
  const expected = createHmac('sha256', options.key).update(`${TOKEN_PREFIX}.${parts[1]}`).digest();
  if (!timingSafeEqual(given, expected)) {
    throw refusal('signature');
  }
  const payload = payloadOf(dataBytes);
  const now = options.now?.() ?? Date.now();
  if (payload.exp <= now) {
    throw refusal('expired');
  }
  if (payload.tool !== target.toolName) {
    throw refusal('tool');
  }
  if (payload.visitor !== target.visitorId) {
    throw refusal('visitor');
  }
  let args: string;
  try {
    args = hashArguments(target.arguments);
  } catch {
    throw refusal('arguments');
  }
  if (payload.args !== args) {
    throw refusal('arguments');
  }
  // Spent only on exactly true, so a store answering with a count, a driver's result object or a text replays nothing.
  if (await options.store.consume(payload.jti, payload.exp) !== true) {
    throw refusal('replayed');
  }
  return { toolName: payload.tool, argumentsHash: payload.args, visitorId: payload.visitor, expiresAt: payload.exp };
}
