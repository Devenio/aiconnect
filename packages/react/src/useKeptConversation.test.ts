// The conversation every chat keeps for the rest of the tab's visit (useKeptConversation.ts), read from `useAiChat` on
// the stand-ins of React (chatHook.testing.ts): what a page takes back, keeps and forgets as the visitor's AI connects,
// disconnects or changes account.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type {
  AiConnect, ChatMessage, ChatRequest, ChatResponse, ConnectionState, ProviderSession, ToolSource,
} from '@tensorpass/aiconnect';
import { INTERRUPTED_RESULT } from './interruptedCalls.ts';
import { conversationKey } from './savedConversation.ts';
import type { ChatTurn, UseAiChatOptions } from './useAiChat.ts';
import { answer, bookSession, cells, connect, runCleanups, useAiChat } from './chatHook.testing.ts';

// A page's tab, whose sessionStorage a test reads and writes in the map it returns. The page never goes.
function openTab(t: { after: (cleanup: () => void) => void }): Map<string, string> {
  const values = new Map<string, string>();
  const sessionStorage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key),
  };
  Object.assign(globalThis, { window: { sessionStorage, addEventListener() {}, removeEventListener() {} } });
  // The chat leaves the page before the tab goes, so its cleanups find the window they listened on.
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

// Lets the settled state the effects wait for arrive.
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

// The cells of the hook, in the order it asks for them: the key, read once, comes first, then the transcript, the
// running answer, the guard's ref and state and the turns; whether the page took the conversation back follows the
// ref of the conversation's approvals, the count of its restarts, the ref of the turns as written last, the ref of
// where each turn's messages begin, the ref of whether the chat left the page and the four refs of the kept
// conversation: what answered the page, whether this chat holds the key, the latest values of the hook and the
// conversation's id.
const turnsCell = 5;
const restoredCell = 17;

const BOOKS = 'You answer about books.';
const options: UseAiChatOptions = { system: BOOKS };
// The key `useAiChat` keeps the conversation of `options` under.
const SHOP = conversationKey({ variant: 'hook', system: BOOKS });

const PIRANESI = 'https://books.example/piranesi';

// What an earlier page of the shop kept: one question, answered after a search that gave the book's address.
const keptShop = JSON.stringify({
  format: 2,
  account: null,
  open: true,
  turns: [{ question: 'Which book?', answer: `Try [Piranesi](${PIRANESI}).`, tools: [] }],
  exchanges: [[
    { role: 'user', content: 'Which book?' },
    { role: 'assistant', content: '', toolCalls: [{ id: 'c1', name: 'search_books', arguments: {} }] },
    { role: 'tool', toolCallId: 'c1', name: 'search_books', content: JSON.stringify({ url: PIRANESI }) },
    { role: 'assistant', content: `Try [Piranesi](${PIRANESI}).` },
  ]],
});

// What an earlier page kept, answered by another account or by the free answers.
const keptBy = (fields: object) => JSON.stringify({ ...JSON.parse(keptShop) as object, ...fields });

test('a chat takes back an earlier page\'s conversation, under this page\'s instructions and links', async (t) => {
  const tab = openTab(t);
  tab.set(SHOP, keptShop);
  const { session, requests } = bookSession('Circe, also a myth told again.');
  connect(session);
  useRenderedChat(options);
  await settle();
  const chat = useRenderedChat(options);
  await settle();
  assert.equal(cells.values[restoredCell], true);
  assert.deepEqual((cells.values[turnsCell] as ChatTurn[]).map(({ question }) => question), ['Which book?']);
  assert.equal(chat.linkAllowed(PIRANESI), true, 'the search the earlier page ran gave this address');
  await chat.send('And another one?');
  const [instructions, ...sent] = requests[0].messages;
  assert.match(String(instructions.content), /You answer about books\./);
  assert.deepEqual(sent.filter(({ role }) => role === 'user').map(({ content }) => content),
    ['Which book?', 'And another one?']);
});

test('a chat keeps each exchange once its answer ends, and New chat forgets it', async (t) => {
  const tab = openTab(t);
  const { session } = bookSession('Try Piranesi.');
  connect(session);
  const chat = useRenderedChat(options);
  await settle();
  assert.equal(tab.size, 0, 'an empty conversation keeps nothing');
  await chat.send('Which book next?');
  useRenderedChat(options);
  await settle();
  const kept = JSON.parse(tab.get(SHOP)!) as { turns: ChatTurn[]; exchanges: ChatMessage[][] };
  assert.deepEqual(kept.turns.map(({ question, answer: text }) => ({ question, text })), [
    { question: 'Which book next?', text: 'Try Piranesi.' },
  ]);
  assert.deepEqual(kept.exchanges.flat().map(({ content }) => content), ['Which book next?', 'Try Piranesi.']);
  chat.reset();
  useRenderedChat(options);
  await settle();
  assert.equal(tab.size, 0);
});

// A page that has not connected yet as it loads: `disconnected` for a wallet that is locked, which answers `status`
// as it does for a site the visitor never approved, or `noWallet` for an Android phone whose TensorPass app has not
// answered yet; `free` is `noWallet` on a site with a site key, whose free answers answer the page meanwhile. The page
// connects to `link` once `tell` gives it the client's next state, as the link notice of the unlock, or the app's
// answer, does, to every listener the chat holds. `requests` holds what the page sent, to either.
function unconnectedPage(status: 'disconnected' | 'noWallet' | 'free',
  link: Partial<ConnectionState & { status: 'connected' }> = {}) {
  const { session, requests } = bookSession();
  connect(session, link);
  const { client } = cells.context as { client: AiConnect & { state: ConnectionState } };
  const connected = client.state;
  const free: ConnectionState = { status: 'noWallet', free: { session, left: 2 } };
  const listeners = new Set<(state: ConnectionState) => void>();
  client.state = status === 'free' ? free : { status };
  const subscribe = (listener: (next: ConnectionState) => void) => {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  };
  Object.assign(client, { settledState: async () => client.state, subscribe });
  const tell = (state: ConnectionState) => [...listeners].forEach((listener) => listener(client.state = state));
  return { connected, free, tell, requests };
}

for (const status of ['noWallet', 'disconnected'] as const) {
  test(`a page that has not connected yet, ${status}, keeps the conversation an earlier page kept, and shows none`,
    async (t) => {
      const tab = openTab(t);
      tab.set(SHOP, keptShop);
      unconnectedPage(status);
      useRenderedChat(options);
      await settle();
      useRenderedChat(options);
      await settle();
      assert.equal(tab.get(SHOP), keptShop);
      assert.deepEqual(cells.values[turnsCell], []);
      assert.equal(cells.values[restoredCell], false);
    });
}

test('a reload while the wallet is locked keeps the conversation, takes it back at the unlock, and a later '
  + 'disconnect forgets it', async (t) => {
  const tab = openTab(t);
  tab.set(SHOP, keptShop);
  const { connected, tell } = unconnectedPage('disconnected');
  useRenderedChat(options);
  await settle();
  assert.equal(tab.size, 1, 'the locked page keeps the conversation');
  tell(connected);
  useRenderedChat(options);
  await settle();
  assert.equal(cells.values[restoredCell], true);
  assert.deepEqual((cells.values[turnsCell] as ChatTurn[]).map(({ question }) => question), ['Which book?']);
  tell({ status: 'disconnected' });
  assert.equal(tab.size, 0, 'a disconnect during the visit forgets it');
});

test('a page that loads before the TensorPass app answers keeps the conversation and takes it back once the app '
  + 'connects it', async (t) => {
  const tab = openTab(t);
  tab.set(SHOP, keptShop);
  const { connected, tell } = unconnectedPage('noWallet');
  useRenderedChat(options);
  await settle();
  tell({ status: 'checking' });
  tell({ status: 'noWallet' });
  assert.equal(tab.size, 1);
  tell(connected);
  useRenderedChat(options);
  await settle();
  assert.equal(cells.values[restoredCell], true);
  assert.deepEqual((cells.values[turnsCell] as ChatTurn[]).map(({ question }) => question), ['Which book?']);
  assert.equal(tab.size, 1);
});

test('a sign out of the web account that connected the page forgets the conversation', async (t) => {
  const tab = openTab(t);
  tab.set(SHOP, keptBy({ account: 'openrouter' }));
  const { connected, tell } = unconnectedPage('noWallet', { account: 'openrouter' });
  useRenderedChat(options);
  await settle();
  tell(connected);
  useRenderedChat(options);
  await settle();
  assert.equal(cells.values[restoredCell], true);
  assert.equal(tab.size, 1);
  tell({ status: 'noWallet' });
  assert.equal(tab.size, 0);
  useRenderedChat(options);
  await settle();
  assert.equal(tab.size, 0, 'the page keeps nothing once no AI answers it');
});

test('the free answers keep what they answer for the next page they answer, past their end', async (t) => {
  const tab = openTab(t);
  const { tell } = unconnectedPage('free');
  const chat = useRenderedChat(options);
  await settle();
  await chat.send('Which book next?');
  useRenderedChat(options);
  await settle();
  assert.equal(tab.has(SHOP), true, 'the free conversation is kept in the tab');
  tell({ status: 'noWallet', free: { left: 0, ended: 'free_used' } });
  useRenderedChat(options);
  await settle();
  unconnectedPage('free');
  useRenderedChat(options);
  await settle();
  const next = useRenderedChat(options);
  assert.equal(next.restored, true);
  assert.deepEqual(next.turns.map(({ question }) => question), ['Which book next?']);
});

test('a sign out that leaves the free answers answering starts the chat again, and they keep only what they answer',
  async (t) => {
    const tab = openTab(t);
    tab.set(SHOP, keptBy({ account: 'openrouter' }));
    const { connected, free, tell, requests } = unconnectedPage('noWallet', { account: 'openrouter' });
    useRenderedChat(options);
    await settle();
    tell(connected);
    useRenderedChat(options);
    await settle();
    tell(free);
    assert.equal(tab.size, 0, 'the account\'s conversation goes with its sign in');
    assert.deepEqual(useRenderedChat(options).turns, []);
    await useRenderedChat(options).send('Which book next?');
    useRenderedChat(options);
    await settle();
    const questions = requests[0].messages.filter(({ role }) => role === 'user').map(({ content }) => content);
    assert.deepEqual(questions, ['Which book next?'], 'the account\'s turns never reach the free answers');
    assert.deepEqual((JSON.parse(tab.get(SHOP)!) as { turns: ChatTurn[] }).turns.map(({ question }) => question),
      ['Which book next?']);
  });

// The reproduction of issue #639: on 0.1.24, the TensorPass account received the OpenRouter conversation.
test('a sign out, then a sign in to another account on the same page, sends that account none of the conversation',
  async (t) => {
    const tab = openTab(t);
    const { connected, tell } = unconnectedPage('noWallet');
    const openRouter = bookSession('Try Piranesi.');
    const tensorPass = bookSession('Try Circe.');
    useRenderedChat(options);
    await settle();
    tell({ ...connected, session: openRouter.session, account: 'openrouter' });
    useRenderedChat(options);
    await settle();
    await useRenderedChat(options).send('Which book for my sister?');
    useRenderedChat(options);
    await settle();
    tell({ status: 'noWallet' });
    useRenderedChat(options);
    await settle();
    tell({ ...connected, session: tensorPass.session, account: 'tensorpass' });
    assert.deepEqual(useRenderedChat(options).turns, [], 'the chat shows no earlier turn');
    await settle();
    await useRenderedChat(options).send('A book?');
    useRenderedChat(options);
    await settle();
    const questionsOf = (request: ChatRequest) => request.messages.flatMap(({ role, content }) => (
      role === 'user' ? [content] : []));
    assert.deepEqual(questionsOf(tensorPass.requests[0]), ['A book?']);
    assert.deepEqual((JSON.parse(tab.get(SHOP)!) as { turns: ChatTurn[] }).turns.map(({ question }) => question),
      ['A book?'], 'the tab keeps the new turn alone');
  });

for (const account of [null, 'tensorpass'] as const) {
  test(`a page the free answers answer first keeps ${account ?? 'the wallet'}'s conversation for it and shows none`,
    async (t) => {
      const tab = openTab(t);
      const kept = keptBy({ account });
      tab.set(SHOP, kept);
      const { connected, tell } = unconnectedPage('free', account ? { account } : {});
      useRenderedChat(options);
      await settle();
      const page = useRenderedChat(options);
      await settle();
      assert.equal(tab.get(SHOP), kept);
      assert.deepEqual(page.turns, []);
      tell(connected);
      const linked = useRenderedChat(options);
      assert.equal(linked.restored, true);
      assert.deepEqual(linked.turns.map(({ question }) => question), ['Which book?']);
    });
}

test('a conversation another account answered is forgotten in place of reaching this page\'s account', async (t) => {
  const tab = openTab(t);
  tab.set(SHOP, keptShop);
  const { session, requests } = bookSession('Circe.');
  connect(session, { account: 'openrouter' });
  useRenderedChat(options);
  await settle();
  const chat = useRenderedChat(options);
  await settle();
  assert.equal(tab.size, 0);
  assert.deepEqual(cells.values[turnsCell], []);
  assert.equal(cells.values[restoredCell], false);
  await chat.send('A book?');
  assert.deepEqual(requests[0].messages.filter(({ role }) => role === 'user').map(({ content }) => content),
    ['A book?']);
  useRenderedChat(options);
  await settle();
  assert.equal((JSON.parse(tab.get(SHOP)!) as { account: string }).account, 'openrouter');
});

for (const status of ['noWallet', 'disconnected'] as const) {
  test(`a page that loads ${status} forgets the conversation once another account connects it`, async (t) => {
    const tab = openTab(t);
    tab.set(SHOP, keptShop);
    const { connected, tell } = unconnectedPage(status, { account: 'openrouter' });
    useRenderedChat(options);
    await settle();
    assert.equal(tab.size, 1);
    tell(connected);
    useRenderedChat(options);
    await settle();
    assert.equal(tab.size, 0);
    assert.deepEqual(cells.values[turnsCell], []);
    assert.equal(cells.values[restoredCell], false);
  });
}

// The state of a page that OpenRouter answers under the sign in `signInId`.
const signedIn = (signInId: string) => ({ account: 'openrouter' as const, signInId });

test('a chat keeps its conversation with the sign in that answers it', async (t) => {
  const tab = openTab(t);
  const { session } = bookSession('Noted.');
  connect(session, signedIn('first-visitor'));
  useRenderedChat(options);
  await settle();
  await useRenderedChat(options).send('My file number is 4411');
  useRenderedChat(options);
  await settle();
  const kept = JSON.parse(tab.get(SHOP)!) as { account: string; signInId?: string };
  assert.deepEqual([kept.account, kept.signInId], ['openrouter', 'first-visitor']);
});

test('a conversation another sign in to the same account kept is forgotten in place of reaching this one',
  async (t) => {
    const tab = openTab(t);
    tab.set(SHOP, keptBy({ account: 'openrouter', signInId: 'first-visitor' }));
    const { session, requests } = bookSession('Hello.');
    connect(session, signedIn('next-visitor'));
    useRenderedChat(options);
    await settle();
    const chat = useRenderedChat(options);
    await settle();
    assert.equal(cells.values[restoredCell], false);
    assert.deepEqual(cells.values[turnsCell], []);
    assert.equal(tab.has(SHOP), false);
    await chat.send('A book?');
    assert.deepEqual(requests[0].messages.filter(({ role }) => role === 'user').map(({ content }) => content),
      ['A book?']);
  });

test('a chat that still shows the turns of a sign in that ended keeps them for no one, until New chat', async (t) => {
  const tab = openTab(t);
  const { session } = bookSession('Noted.', 'Hello.');
  connect(session, signedIn('first-visitor'));
  const { client } = cells.context as { client: AiConnect & { state: ConnectionState } };
  useRenderedChat(options);
  await settle();
  await useRenderedChat(options).send('My file number is 4411');
  useRenderedChat(options);
  await settle();
  assert.equal(tab.has(SHOP), true);
  // The visitor signed out, which forgot the conversation, and the next visitor signed in, as a page that missed both
  // in a frozen tab, or kept hidden by React, finds it.
  tab.clear();
  client.state = { ...client.state, ...signedIn('next-visitor') };
  const stale = useRenderedChat(options);
  await settle();
  useRenderedChat(options);
  assert.equal(stale.turns.length, 1, 'the page itself still shows them');
  assert.equal(tab.has(SHOP), false, 'the first visitor\'s turns are kept for the next visitor\'s pages');
  stale.reset();
  await useRenderedChat(options).send('A book?');
  useRenderedChat(options);
  await settle();
  const kept = JSON.parse(tab.get(SHOP)!) as { signInId: string; turns: ChatTurn[] };
  assert.deepEqual([kept.signInId, kept.turns.map(({ question }) => question)], ['next-visitor', ['A book?']]);
});

test('a chat keeps its conversation under the key it started with when its instructions change', async (t) => {
  const tab = openTab(t);
  const { session } = bookSession('Try Piranesi.');
  connect(session);
  const chat = useRenderedChat(options);
  await settle();
  await chat.send('Which book next?');
  useRenderedChat({ system: 'You answer about returns.' });
  await settle();
  assert.deepEqual([...tab.keys()], [SHOP]);
});

// The shop's order, which runs once for each time the model asks for it.
function orderingShop() {
  const orders: string[] = [];
  const tools: ToolSource = {
    listTools: async () => [{ name: 'place_order', description: 'Order a book', inputSchema: { type: 'object' } }],
    callTool: async () => `{"order":${orders.push('Piranesi')}}`,
  };
  return { orders, shop: { system: BOOKS, tools } };
}

const ORDERING: ChatResponse = { message: { role: 'assistant', content: 'Ordering.', toolCalls: [
  { id: 'o1', name: 'place_order', arguments: { title: 'Piranesi' } }] }, finishReason: 'toolCalls', model: 'm' };

// The model of the shop: it orders the book for the question, holds its answer to the order's result until the chat
// stops it, and answers a later question from the conversation, ordering again when it reads no order.
function orderingSession() {
  const requests: ChatRequest[] = [];
  let reached = () => {};
  const held = new Promise<void>((resolve) => {
    reached = resolve;
  });
  const session: ProviderSession = { providerId: 'aiwallet', model: 'm', chat: async (request) => {
    requests.push(request);
    const last = request.messages.at(-1)!;
    const ordered = request.messages.some((message) => message.role === 'tool');
    if (last.role === 'user') {
      request.onText?.(ordered ? '' : 'Ordering.');
      return ordered ? answer(request, 'Order 1 is placed.') : ORDERING;
    }
    reached();
    request.onText?.('Your ord');
    return new Promise((_resolve, reject) => request.signal?.addEventListener('abort',
      () => reject(request.signal?.reason)));
  } };
  return { session, requests, held };
}

test('a chat that leaves the page while the answer after an order runs keeps the order for the next page',
  async (t) => {
    const tab = openTab(t);
    const { orders, shop } = orderingShop();
    const first = orderingSession();
    connect(first.session);
    const chat = useRenderedChat(shop);
    await settle();
    const sent = chat.send('Order Piranesi');
    await first.held;
    // The order's call and its result were kept as they came; the chat renders, then leaves the page.
    useRenderedChat(shop);
    runCleanups();
    await sent;
    const kept = JSON.parse(tab.get(SHOP)!) as { turns: ChatTurn[]; exchanges: ChatMessage[][] };
    assert.deepEqual(kept.turns.map(({ answer: text, stopped, tools: calls }) => [text, stopped, calls.length]),
      [['Ordering.', true, 1]]);
    assert.deepEqual(kept.exchanges.map((each) => each.map(({ role }) => role)), [['user', 'assistant', 'tool']]);
    const next = orderingSession();
    connect(next.session);
    useRenderedChat(shop);
    await settle();
    const again = useRenderedChat(shop);
    await settle();
    await again.send('Did it go through?');
    assert.deepEqual(orders, ['Piranesi']);
    assert.deepEqual(next.requests[0].messages.map(({ role }) => role),
      ['system', 'user', 'assistant', 'tool', 'user']);
  });

test('a page that closes while the order runs keeps its call, which the next page reads as interrupted', async (t) => {
  const tab = openTab(t);
  const ordering = orderingSession();
  let closedWith = '';
  const shop: UseAiChatOptions = { system: BOOKS, tools: {
    listTools: async () => [{ name: 'place_order', description: 'Order a book', inputSchema: { type: 'object' } }],
    // The page closes as the order's request leaves for the site's server, with what the tab kept at that moment.
    callTool: async () => {
      closedWith = tab.get(SHOP)!;
      return new Promise<string>(() => undefined);
    },
  } };
  connect(ordering.session);
  const chat = useRenderedChat(shop);
  await settle();
  void chat.send('Order Piranesi');
  await settle();
  const kept = JSON.parse(closedWith) as { turns: ChatTurn[]; exchanges: ChatMessage[][] };
  assert.deepEqual(kept.exchanges.map((each) => each.map(({ role }) => role)), [['user', 'assistant']]);
  assert.deepEqual(kept.turns.map(({ stopped, tools }) => [stopped, tools.map(({ result }) => result)]),
    [[true, [null]]]);
  // The chat of the closed page leaves nothing more behind it: the tab holds what it kept when it closed.
  const next = orderingSession();
  connect(next.session);
  tab.set(SHOP, closedWith);
  useRenderedChat(shop);
  await settle();
  const again = useRenderedChat(shop);
  await settle();
  await again.send('Did it go through?');
  const asked = next.requests[0].messages;
  assert.deepEqual(asked.map(({ role }) => role), ['system', 'user', 'assistant', 'tool', 'user']);
  assert.ok(String(asked[3].content).includes(INTERRUPTED_RESULT));
});

const DELETING: ChatResponse = { message: { role: 'assistant', content: '', toolCalls: [
  { id: 'd1', name: 'delete_account', arguments: {} }] }, finishReason: 'toolCalls', model: 'm' };

// The shop whose rule refuses every call to delete the visitor's account, and the model of the shop: it answers the
// first question, asks to delete the account for the second, holds its answer to the refusal until the chat stops it,
// and answers a later question.
function denyingShop() {
  const requests: ChatRequest[] = [];
  let reached = () => {};
  const held = new Promise<void>((resolve) => {
    reached = resolve;
  });
  const session: ProviderSession = { providerId: 'aiwallet', model: 'm', chat: async (request) => {
    requests.push(request);
    const last = request.messages.at(-1)!;
    if (last.role === 'user') {
      return last.content === 'Delete my account' ? DELETING : answer(request, 'Try Piranesi.');
    }
    reached();
    return new Promise((_resolve, reject) => request.signal?.addEventListener('abort',
      () => reject(request.signal?.reason)));
  } };
  const shop: UseAiChatOptions = { system: BOOKS, approval: { mode: 'trust', rules: [{ tool: 'delete_*',
    effect: 'deny' }] }, tools: {
    listTools: async () => [{ name: 'delete_account', description: 'Delete the account', inputSchema: {} }],
    callTool: async () => 'Deleted.',
  } };
  return { session, requests, held, shop };
}

test('a turn stopped after a rule denied its only call keeps its own exchange, so the next page shows what its model '
  + 'reads', async (t) => {
  const tab = openTab(t);
  const first = denyingShop();
  connect(first.session);
  useRenderedChat(first.shop);
  await settle();
  await useRenderedChat(first.shop).send('Which book?');
  const chat = useRenderedChat(first.shop);
  const sent = chat.send('Delete my account');
  await first.held;
  chat.stop();
  await sent;
  useRenderedChat(first.shop);
  const kept = JSON.parse(tab.get(SHOP)!) as { turns: ChatTurn[]; exchanges: ChatMessage[][] };
  const asked = (messages: ChatMessage[]) => messages.flatMap(({ role, content }) => (
    role === 'user' ? [content] : []));
  assert.deepEqual(kept.turns.map(({ question, stopped }) => [question, stopped]),
    [['Which book?', undefined], ['Delete my account', true]]);
  assert.deepEqual(kept.exchanges.map(asked), [['Which book?'], ['Delete my account']]);
  const next = denyingShop();
  connect(next.session);
  useRenderedChat(next.shop);
  await settle();
  const again = useRenderedChat(next.shop);
  await settle();
  await again.send('And another one?');
  assert.deepEqual(asked(next.requests[0].messages), ['Which book?', 'Delete my account', 'And another one?']);
  assert.deepEqual((cells.values[turnsCell] as ChatTurn[]).map(({ question }) => question),
    ['Which book?', 'Delete my account', 'And another one?']);
});
