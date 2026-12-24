// Whether a request to the site's MCP server failed with no answer of the server that the page could read. Such a
// failure says nothing of what the request did: the order of a tool call may have gone through (mcpToolSource.ts), and
// a task may still work (mcpTasks/taskSubscription.ts). `fetch` rejects with a TypeError when the network fails, when
// the connection is cut inside the answer, and when the browser cancels the request of a page the visitor leaves. An
// answer cut on a connection that then closes as if it were whole is no JSON, which is a SyntaxError. A gateway
// answers a 5xx status in the server's place, while the server restarts or works past the gateway's own time limit.

import { SdkHttpError } from '@modelcontextprotocol/client';

const SERVER_ERROR = 500;

export function neverAnswered(error: unknown): boolean {
  return error instanceof TypeError || error instanceof SyntaxError
    || (error instanceof SdkHttpError && (error.status ?? 0) >= SERVER_ERROR);
}

// Whether the body of an error status is a JSON-RPC error, which always has a message. The client's
// isJSONRPCErrorResponse refuses the null id the MCP SDK's server gives the errors it sends with a status.
function isJsonRpcError(body: unknown): boolean {
  try {
    const answer = JSON.parse(String(body)) as { jsonrpc?: unknown; error?: { message?: unknown } | null } | null;
    return answer?.jsonrpc === '2.0' && typeof answer.error?.message === 'string';
  } catch {
    return false;
  }
}

// Whether a `tools/call` lost its answer, so its tool may have acted. A server may refuse a call with a 5xx status of
// its own and a JSON-RPC error in the body, as "Out of stock": that is its answer, and the model reads it. A task's
// requests are asked again after any 5xx status, since they only read the task.
export function answerLost(error: unknown): boolean {
  return neverAnswered(error) && !(error instanceof SdkHttpError && isJsonRpcError(error.data.text));
}
