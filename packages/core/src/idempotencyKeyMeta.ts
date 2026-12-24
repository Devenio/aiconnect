// The key under which an MCP tool call carries its idempotency key in the call's `_meta`, beside the approval token
// (approvalTokenMeta.ts). The browser may send one request again by itself when the connection drops before the answer:
// in Chrome 159, on 24 December 2026, one `tools/call` reached the server three times within 12 milliseconds. Every
// copy holds the same idempotency key, so the server runs the action for the first copy and gives its answer to the
// others, as Stripe does with its Idempotency-Key header (https://docs.stripe.com/api/idempotent_requests). The client
// writes it (mcpToolSource.ts) and the tool's endpoint reads it.
export const IDEMPOTENCY_KEY_META = 'app.tensorpass/idempotencyKey';
