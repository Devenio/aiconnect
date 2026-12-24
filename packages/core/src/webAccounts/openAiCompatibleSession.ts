// The chat session of a web account: the site's page calls the account's chat completions endpoint
// itself, with the visitor's credential, and streams the answer to the conversation loop in the same
// events the wallet sends. The account names who answers before the first text or the result, a refused
// call becomes a `WalletRequestError` with the provider's status, its own message for the site's developer
// and the code the site words for the visitor (failures.ts), and a call refused with 401 renews the
// credential once where the account can, then signs the visitor out of the credential it refused. A provider that
// sends no byte for 5 minutes ends the call (providerSilence.ts).

import { refusalCodeOf } from '../failures.ts';
import type { ChatRequest, ChatResponse, ProviderSession } from '../types.ts';
import { WalletRequestError } from '../walletProvider.ts';
import { AnswerAssembly, requestBody } from './openAiWire.ts';
import type { Chunk } from './openAiWire.ts';
import { PROVIDER_SILENCE_MS, ProviderSilence } from './providerSilence.ts';
import { serverSentEvents } from './serverSentEvents.ts';
import type { WebAccountId, WebCredential } from './webAccountStore.ts';

export type HttpFetch = (input: string, init: RequestInit) => Promise<Response>;

export interface WebSessionConfig {
  providerId: WebAccountId;
  providerName: string;
  model: string;
  endpoint: string;
  // The credential a call carries, read for each call, or null while the store holds none of this account.
  credential: () => Promise<WebCredential | null>;
  // A new credential after a 401 for `refused`, or null where the account has none to renew.
  renew: (refused: WebCredential | null) => Promise<WebCredential | null>;
  // The credential no longer opens the account: the visitor is signed out of it. The page only knows which
  // credential the provider refused, and another tab may have stored a newer one meanwhile.
  onRefused: (refused: WebCredential) => void;
  headers?: Record<string, string>;
  fetch?: HttpFetch;
}

// The characters of a refusal's body read for its message.
const ERROR_DETAIL_LENGTH = 300;

interface ProviderError {
  message?: unknown;
  code?: unknown;
  metadata?: { limit_source?: unknown };
}

// The code that names a refusal more precisely than its status: the gateway's `error.code`, or for OpenRouter,
// whose `error.code` is the status, the budget that stopped the request (`metadata.limit_source`).
function providerCodeOf(detail: ProviderError | undefined): string | undefined {
  if (typeof detail?.code === 'string') {
    return detail.code;
  }
  const source = detail?.metadata?.limit_source;
  return typeof source === 'string' ? source : undefined;
}

// The message OpenRouter and the plan gateway both put in `error.message`, or the start of the body, and
// the code of `providerCodeOf`, by which the chat tells a plan without a subscription from other refusals.
async function refusalOf(config: WebSessionConfig, response: Response): Promise<WalletRequestError> {
  // The whole body is parsed: a JSON refusal cut first stops parsing, and its message and code are lost.
  // OpenRouter's content policy 403 carries the provider's whole payload in `metadata.raw`, for which its docs
  // give no limit (https://openrouter.ai/docs/api/reference/errors-and-debugging).
  const text = await response.text().catch(() => '');
  let message = text.slice(0, ERROR_DETAIL_LENGTH);
  let code: string | undefined;
  try {
    const detail = (JSON.parse(text) as { error?: ProviderError }).error;
    message = typeof detail?.message === 'string' ? detail.message : message;
    code = providerCodeOf(detail);
  } catch {
    // The body is not JSON; its start stands as the message.
  }
  const status = response.status;
  return new WalletRequestError(
    `${config.providerName}: ${message || `HTTP ${status}`}`, status, undefined, refusalCodeOf(status, code),
  );
}

// The status of a provider the page could not reach.
const UNREACHABLE_STATUS = 502;

// The failure of a call the page could not send, as on a network failure.
function unreachable(providerName: string, failure: unknown): WalletRequestError {
  const message = failure instanceof Error ? failure.message : String(failure);
  return new WalletRequestError(`${providerName}: ${message}`, UNREACHABLE_STATUS, undefined, 'provider_unreachable');
}

// The fetch of every call the page makes to a provider: a chat call, and for TensorPass the code exchange, the
// renewal, the plan and the revocation (tensorPassAccount.ts). A call that reaches no provider, as on a network
// failure, fails with the provider's name and the code `provider_unreachable`; a call the page stopped keeps
// its abort.
export function reaching(providerName: string, send: HttpFetch): HttpFetch {
  return async (input, init) => {
    try {
      return await send(input, init);
    } catch (failure) {
      if (init.signal?.aborted) {
        throw failure;
      }
      throw unreachable(providerName, failure);
    }
  };
}

// The header that carries a credential to its provider: an OpenRouter key or a TensorPass plan token.
export function bearerOf(credential: WebCredential | null): Record<string, string> {
  if (!credential) {
    return {};
  }
  return { Authorization: `Bearer ${credential.account === 'openrouter' ? credential.key : credential.accessToken}` };
}

// The status of a provider that stopped sending: the status of a gateway that timed out.
const SILENT_STATUS = 504;

// A provider silent for the whole limit failed before any text, so Auto moves to the next account as for any
// failure before text, and stopped the answer in its middle once text arrived.
function silentProvider(config: WebSessionConfig, started: boolean): WalletRequestError {
  const message = `${config.providerName}: no byte for ${PROVIDER_SILENCE_MS / 1_000} seconds`;
  return new WalletRequestError(message, SILENT_STATUS, undefined, started ? 'answer_interrupted' : 'provider_down');
}

// A chat call and the silence limit it runs under, which the page's stop aborts as well.
interface ChatCall {
  config: WebSessionConfig;
  request: ChatRequest;
  silence: ProviderSilence;
}

// The call, whose wait for the headers counts as silence. A provider silent until the limit failed before any text.
async function send({ config, request, silence }: ChatCall, headers: Record<string, string>): Promise<Response> {
  silence.heard();
  try {
    const response = await reaching(config.providerName, config.fetch ?? fetch)(config.endpoint, {
      method: 'POST',
      signal: silence.signal,
      headers: { 'Content-Type': 'application/json', ...config.headers, ...headers },
      body: JSON.stringify(requestBody(config.model, request)),
    });
    silence.heard();
    return response;
  } catch (failure) {
    throw silence.expired && !request.signal?.aborted ? silentProvider(config, false) : failure;
  }
}

async function answered(call: ChatCall): Promise<Response> {
  const { config } = call;
  let sent = await config.credential();
  let response = await send(call, bearerOf(sent));
  if (response.status === 401) {
    const renewed = await config.renew(sent);
    if (renewed) {
      await response.body?.cancel().catch(() => undefined);
      sent = renewed;
      response = await send(call, bearerOf(sent));
    }
  }
  if (response.status === 401 && sent) {
    config.onRefused(sent);
  }
  if (!response.ok) {
    throw await refusalOf(config, response);
  }
  return response;
}

// A provider that fails after the stream opened sends an event with `error` in place of a chunk. Once text
// arrived, the answer was cut in the middle.
function throwStreamError(config: WebSessionConfig, event: Record<string, unknown>, started: boolean): void {
  const failure = event.error as ProviderError | undefined;
  if (failure) {
    const message = typeof failure.message === 'string' ? failure.message : 'the answer stopped';
    const status = typeof failure.code === 'number' ? failure.code : UNREACHABLE_STATUS;
    const code = started ? 'answer_interrupted' : refusalCodeOf(status, providerCodeOf(failure));
    throw new WalletRequestError(`${config.providerName}: ${message}`, status, undefined, code);
  }
}

// A stream that breaks on its own, too long or cut by the network, stopped the answer: in its middle once
// text arrived, before it otherwise. An answer whose tool call has arguments that are not a JSON object ends after
// its start, so it stopped in its middle. A tool call cut at the token limit ends the answer with the reason of the
// limit (openAiWire.ts).
function brokenStream(config: WebSessionConfig, failure: unknown, started: boolean): WalletRequestError {
  const message = failure instanceof Error ? failure.message : String(failure);
  const code = started ? 'answer_interrupted' : 'provider_unreachable';
  return new WalletRequestError(`${config.providerName}: ${message}`, UNREACHABLE_STATUS, undefined, code);
}

// OpenRouter and the plan gateway end an answer with a finish reason, then `[DONE]`. A body that closes with
// neither was cut off: the text already streamed stays, and the answer is interrupted.
const NO_FINISH_SIGNAL = 'the answer ended without a finish signal';

async function chat(config: WebSessionConfig, request: ChatRequest): Promise<ChatResponse> {
  const silence = new ProviderSilence(request.signal);
  const call = { config, request, silence };
  try {
    return await streamedAnswer(call, await answered(call));
  } finally {
    silence.end();
  }
}

async function streamedAnswer({ config, request, silence }: ChatCall, response: Response): Promise<ChatResponse> {
  const answer = new AnswerAssembly(config.model);
  let started = false;
  const start = () => {
    if (!started) {
      started = true;
      request.onStart?.({ providerName: config.providerName, model: answer.model });
    }
  };
  const events = serverSentEvents(response.body && silence.watch(response.body));
  try {
    let next = await events.next();
    for (; !next.done; next = await events.next()) {
      throwStreamError(config, next.value, started);
      const text = answer.add(next.value as Chunk);
      if (text) {
        start();
        request.onText?.(text);
      }
    }
    if (!next.value && !answer.hasFinishReason()) {
      throw brokenStream(config, new Error(NO_FINISH_SIGNAL), started);
    }
    start();
    return answer.response(request.messages);
  } catch (failure) {
    if (silence.expired && !request.signal?.aborted) {
      throw silentProvider(config, started);
    }
    throw failure instanceof WalletRequestError || request.signal?.aborted
      ? failure : brokenStream(config, failure, started);
  } finally {
    // A loop left by a throw, an error event or an `onText` that fails, leaves the reader suspended, so it is
    // ended here: its own `finally` cancels the provider's stream, which stops the answer and its billing.
    await events.return(false);
  }
}

export function webSession(config: WebSessionConfig): ProviderSession {
  return { providerId: config.providerId, model: config.model, chat: (request) => chat(config, request) };
}
