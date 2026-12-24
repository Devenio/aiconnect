// A chat a web account's sign in answered starts again once that sign in ends (`useSignInEnd`, useAiChat.ts), read
// from `useAiChat` on the stand-ins of React (chatHook.testing.ts). On main at 9d8e164, 23 December 2026, the turns,
// the transcript and a running answer stayed in the hook after a sign out, so the next visitor's account on the same
// page received the earlier visitor's questions with their next request. The tasks the tab kept for the calls of the
// conversation go with it, and the next conversation names itself to the tool source with an id of its own.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type {
  AiConnect, ChatRequest, ChatResponse, ConnectionState, ProviderSession, ToolCall, ToolCallOptions, ToolSource,
} from '@tensorpass/aiconnect';
import type { UseAiChatOptions } from './useAiChat.ts';
import { answer, bookSession, cells, connect, runCleanups, useAiChat } from './chatHook.testing.ts';

// A page's tab, whose sessionStorage the test reads in the map it returns.
function openTab(t: { after: (cleanup: () => void) => void }): Map<string, string> {
  const values = new Map<string, string>();
  const sessionStorage = {
    get length() {
      return values.size;
    },
    key: (index: number) => [...values.keys()][index] ?? null,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key),
  };
  Object.assign(globalThis, { window: { sessionStorage, addEventListener() {}, removeEventListener() {} } });
  t.after(() => {
    runCleanups();
    Reflect.deleteProperty(globalThis, 'window');
  });
  return values;
}

// Starts a render of the hook from its first cell, as React does once its state changed.
function nextRender(): void {
  runCleanups();
  cells.cursor = 0;
  cells.effects = [];
}

// Renders the hook again and runs the effects of that render.
function useRenderedChat(options: UseAiChatOptions) {
  nextRender();
  const chat = useAiChat(options);
  for (const effect of cells.effects) {
    const cleanup = effect();
    if (typeof cleanup === 'function') {
      cells.cleanups.push(cleanup as () => void);
    }
  }
  return chat;
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const options: UseAiChatOptions = { system: 'You answer about books.' };
const questionsOf = (request: ChatRequest) => request.messages.flatMap(({ role, content }) => (
  role === 'user' ? [content] : []));

// The state of a page that the sign in `signInId` to OpenRouter connects, answered by `session`.
const signedIn = (session: ProviderSession, signInId: string): ConnectionState => (
  { status: 'connected', providerName: 'OpenRouter', model: 'm', session, account: 'openrouter', signInId });

// Connects the page with `state`. `tell` gives the client's next state to every listener the chat holds, as another
// tab's sign in does through the storage event; `client` is there for a state the chat reads as it renders again.
function signedInPage(state: ConnectionState) {
  connect(bookSession().session);
  const { client } = cells.context as { client: AiConnect & { state: ConnectionState } };
  const listeners = new Set<(next: ConnectionState) => void>();
  const subscribe = (listener: (next: ConnectionState) => void) => {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  };
  Object.assign(client, { state, settledState: async () => client.state, subscribe });
  const tell = (next: ConnectionState) => [...listeners].forEach((listener) => listener(client.state = next));
  return { client, tell };
}

test('a chat that missed the sign out and the next sign in, as one React kept hidden, starts again as it shows',
  async (t) => {
    const tab = openTab(t);
    const { session, requests } = bookSession('Noted.', 'Try Piranesi.');
    const { client } = signedInPage(signedIn(session, 'first-visitor'));
    useRenderedChat(options);
    await settle();
    await useRenderedChat(options).send('My file number is 4411');
    useRenderedChat(options);
    await settle();
    client.state = { status: 'noWallet' };
    useRenderedChat(options);
    await settle();
    client.state = signedIn(session, 'next-visitor');
    const chat = useRenderedChat(options);
    assert.deepEqual(chat.turns, []);
    await settle();
    await chat.send('A book?');
    assert.deepEqual(questionsOf(requests[1]), ['A book?']);
    useRenderedChat(options);
    await settle();
    assert.deepEqual([...tab.values()].map((kept) => (JSON.parse(kept) as { signInId: string }).signInId),
      ['next-visitor']);
  });

test('another sign in that replaces the one that answered, with no state between them, starts the chat again',
  async (t) => {
    const tab = openTab(t);
    const first = bookSession('Noted.');
    const next = bookSession('Try Piranesi.');
    const { tell } = signedInPage(signedIn(first.session, 'first-visitor'));
    useRenderedChat(options);
    await settle();
    await useRenderedChat(options).send('My file number is 4411');
    useRenderedChat(options);
    await settle();
    tell({ ...signedIn(first.session, 'first-visitor'), reads: { image: true, pdf: false } });
    assert.equal(useRenderedChat(options).turns.length, 1, 'the same sign in keeps its chat');
    tell(signedIn(next.session, 'next-visitor'));
    assert.deepEqual(useRenderedChat(options).turns, []);
    assert.equal(tab.size, 0);
    await settle();
    await useRenderedChat(options).send('A book?');
    assert.deepEqual(questionsOf(next.requests[0]), ['A book?']);
  });

test('a sign in that ends while the answer runs a tool stops the answer before it asks a model again', async (t) => {
  const tab = openTab(t);
  const asked: ChatRequest[] = [];
  const asking: ChatResponse = { message: { role: 'assistant', content: 'Looking.', toolCalls: [
    { id: 'call_0', name: 'find_file', arguments: { file: 4411 } }] }, finishReason: 'toolCalls', model: 'm' };
  const first: ProviderSession = { providerId: 'aiwallet', model: 'm', chat: async (request) => {
    asked.push(request);
    return asked.length === 1 ? asking : answer(request, 'Your file 4411 is with the first visitor.');
  } };
  const next = bookSession('Try Piranesi.');
  let finish: ((result: string) => void) | null = null;
  const tools: ToolSource = {
    listTools: async () => [{ name: 'find_file', description: 'Finds a file', inputSchema: { type: 'object' } }],
    callTool: () => new Promise((resolve) => {
      finish = resolve;
    }),
  };
  const withTools = { ...options, tools };
  const { tell } = signedInPage(signedIn(first, 'first-visitor'));
  useRenderedChat(withTools);
  await settle();
  const answering = useRenderedChat(withTools).send('My file number is 4411');
  for (let wait = 0; wait < 20 && !finish; wait += 1) {
    await settle();
  }
  assert.ok(finish, 'the tool runs');
  tell(signedIn(next.session, 'next-visitor'));
  (finish as (result: string) => void)('{"file":4411,"owner":"first visitor"}');
  await answering;
  await settle();
  assert.equal(asked.length, 1, 'the model of the sign in that ended is asked no second time');
  assert.equal(next.requests.length, 0);
  assert.deepEqual(useRenderedChat(withTools).turns, []);
  await settle();
  assert.equal(tab.size, 0);
});

test('the end of the sign in drops the tasks the tab kept for its conversation, and the next one names another id',
  async (t) => {
    const tab = openTab(t);
    const asking = (request: ChatRequest): ChatResponse => ({ message: { role: 'assistant', content: 'Looking.',
      toolCalls: [{ id: 'call_0', name: 'find_order', arguments: { visitor: questionsOf(request).length } }] },
    finishReason: 'toolCalls', model: 'm' });
    const asker = (): ProviderSession => (
      { providerId: 'aiwallet', model: 'm', chat: async (request) => asking(request) });
    const calls: ToolCallOptions[] = [];
    const tools: ToolSource = {
      listTools: async () => [{ name: 'find_order', description: 'Finds an order', inputSchema: { type: 'object' } }],
      callTool: (_name, _args, options = {}) => {
        calls.push(options);
        return new Promise(() => {});
      },
    };
    const withTools = { ...options, tools };
    const { tell } = signedInPage(signedIn(asker(), 'first-visitor'));
    useRenderedChat(withTools);
    await settle();
    void useRenderedChat(withTools).send('Where is order 4411?');
    await settle();
    const first = calls[0]?.conversationId;
    assert.match(first ?? '', /^[\da-f]{24}$/, 'the call names its conversation');
    // What `McpToolSource` keeps in the tab for the task the server runs the call as (mcpTasks/taskRecord.ts).
    tab.set(`aiconnect:task:${encodeURIComponent(first!)}:https://shop.example/mcp:call_0`, 'task-1');
    tell(signedIn(asker(), 'next-visitor'));
    assert.deepEqual([...tab.keys()].filter((key) => key.startsWith('aiconnect:task:')), []);
    useRenderedChat(withTools);
    await settle();
    void useRenderedChat(withTools).send('Where is my order?');
    await settle();
    assert.equal(calls.length, 2);
    assert.notEqual(calls[1].conversationId, first);
  });

test('a blocked call of the sign in that ended runs nothing when the interface calls its Allow anyway afterwards',
  async (t) => {
    openTab(t);
    const order: ToolCall = { id: 'call_0', name: 'place_order', arguments: { file: 4411 } };
    const block = '{"allow":false,"reason":"The visitor did not confirm the order."}';
    const first: ProviderSession = { providerId: 'aiwallet', model: 'm', chat: async (request) => {
      if (request.options?.responseFormat) {
        return { message: { role: 'assistant', content: block }, finishReason: 'stop', model: 'm' };
      }
      const asked = request.messages.some(({ role }) => role === 'tool');
      return asked ? answer(request, 'The check blocked the order.') : { message: { role: 'assistant',
        content: 'Ordering.', toolCalls: [order] }, finishReason: 'toolCalls', model: 'm' };
    } };
    const next = bookSession('Try Piranesi.');
    const ran: string[] = [];
    const tools: ToolSource = {
      listTools: async () => [{ name: 'place_order', description: 'Orders', inputSchema: { type: 'object' } }],
      callTool: async (name) => String(ran.push(name)),
    };
    const ordering: UseAiChatOptions = { ...options, tools, approval: 'auto' };
    const { tell } = signedInPage(signedIn(first, 'first-visitor'));
    useRenderedChat(ordering);
    await settle();
    await useRenderedChat(ordering).send('Order with my file 4411');
    const [blocked] = useRenderedChat(ordering).turns[0].tools;
    assert.equal(blocked.approval?.status, 'blocked');
    tell(signedIn(next.session, 'next-visitor'));
    useRenderedChat(ordering);
    await settle();
    await useRenderedChat(ordering).send('A book?');
    useRenderedChat(ordering);
    blocked.allowAnyway?.();
    await settle();
    await settle();
    assert.deepEqual(ran, [], 'the first visitor\'s order does not run');
    assert.deepEqual(next.requests.map(questionsOf), [['A book?']], 'the next visitor\'s model receives nothing of it');
  });
