// The stand-ins of React's state and of `useAiConnect` that `useAiChat.ts`, `useKeptConversation.ts` and
// `cosignWatch.ts` run on in the tests of the hook, with the sessions and the connected page the tests share. A test
// module, left out of the build: it loads the hook once its stand-ins are in place, so a test imports the hook from
// here.

import { registerHooks } from 'node:module';
import type { AiConnect, ChatRequest, ChatResponse, ConnectionState, ProviderSession } from '@tensorpass/aiconnect';

// The hook's state: each `useState` and `useRef` of the hook, in order, which a render reads again from `cursor`
// on as React does, and the effects the last render asked for, which a test runs as React would after it.
interface HookCells {
  values: unknown[];
  cursor: number;
  effects: (() => unknown)[];
  // What the effects of the last render return, run before the next render's effects as React runs them.
  cleanups: (() => void)[];
  context: unknown;
}
export const cells: HookCells = { values: [], cursor: 0, effects: [], cleanups: [], context: null };

export function runCleanups(): void {
  for (const cleanup of cells.cleanups.splice(0)) {
    cleanup();
  }
}
Object.assign(globalThis, { aiChatTestCells: cells });

const reactStandIn = `
const cells = globalThis.aiChatTestCells;
export function useState(initial) {
  const index = cells.cursor++;
  if (index === cells.values.length) {
    cells.values.push(typeof initial === 'function' ? initial() : initial);
  }
  const set = (next) => { cells.values[index] = typeof next === 'function' ? next(cells.values[index]) : next; };
  return [cells.values[index], set];
}
export function useRef(initial) {
  const index = cells.cursor++;
  if (index === cells.values.length) {
    cells.values.push({ current: initial });
  }
  return cells.values[index];
}
export function useCallback(callback) {
  return callback;
}
export function useEffect(effect) {
  cells.effects.push(effect);
}
export const useLayoutEffect = useEffect;
`;
const providerStandIn = 'export function useAiConnect() { return globalThis.aiChatTestCells.context; }';

registerHooks({
  resolve(specifier, context, nextResolve) {
    const parent = context.parentURL ?? '';
    if (['/useAiChat.ts', '/useKeptConversation.ts', '/cosignWatch.ts'].some((name) => parent.endsWith(name))) {
      if (specifier === 'react') {
        return { url: `data:text/javascript,${encodeURIComponent(reactStandIn)}`, shortCircuit: true };
      }
      if (specifier === './AiConnectProvider.tsx') {
        return { url: `data:text/javascript,${encodeURIComponent(providerStandIn)}`, shortCircuit: true };
      }
    }
    return nextResolve(specifier, context);
  },
});

export const { useAiChat, useChatKeptUnder } = await import('./useAiChat.ts');
const { useConversationKey } = await import('./useKeptConversation.ts');

// The chat as the modules hold it, under the cells `useAiChat` takes, with the continuation of their Try again.
export function useModuleCells(options: Parameters<typeof useAiChat>[0]) {
  return useChatKeptUnder(options, useConversationKey('hook', options.system));
}
const { builtInModuleMessages } = await import('./moduleMessages.ts');
export const { builtInFailureMessages } = await import('./messages.ts');

// Streams the text as one piece, then ends the answer with it, as a session does.
export function answer(request: ChatRequest, text: string): ChatResponse {
  request.onText?.(text);
  return { message: { role: 'assistant', content: text }, finishReason: 'stop', model: 'm' };
}

// A session that answers each question with the answer of its turn, and keeps every chat it is asked.
export function bookSession(...answers: string[]) {
  const requests: ChatRequest[] = [];
  const session: ProviderSession = {
    providerId: 'aiwallet',
    model: 'm',
    chat: async (request) => {
      requests.push(request);
      return answer(request, answers[requests.length - 1] ?? 'More');
    },
  };
  return { session, requests };
}

// Empties the hook's cells and connects the page to the session, through an account that reads no images unless
// `link` says otherwise.
export function connect(session: ProviderSession, link: Partial<ConnectionState & { status: 'connected' }> = {}): void {
  runCleanups();
  cells.values = [];
  cells.cursor = 0;
  cells.effects = [];
  const reads = { image: false, pdf: false };
  const state = { status: 'connected', providerName: 'Claude', model: 'm', session, reads, ...link };
  const client = { state, settledState: async () => state, subscribe: () => () => undefined } as unknown as AiConnect;
  cells.context = {
    client, state, moduleMessages: builtInModuleMessages.en, failureMessages: builtInFailureMessages.en,
  };
}
