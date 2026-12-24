// A call whose tool source can resume it (`ToolSource.resume`), as `McpToolSource` does for a task its server keeps,
// read from `useAiChat` on the stand-ins of React (chatHook.testing.ts): a page that loads while the call runs asks the
// source for its result, continues the turn with the model's answer and runs the tool no second time; a chat that
// leaves the page, as on a route change, leaves the call waiting for the page that shows it next; and a source with no
// `resume` gives such a call the interrupted result.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type {
  AiConnect, ChatRequest, ChatResponse, ConnectionState, ProviderSession, ToolCall, ToolCallOptions, ToolResumeOptions,
  ToolSource,
} from '@tensorpass/aiconnect';
import { conversationKey } from './savedConversation.ts';
import type { ChatTurn, UseAiChatOptions } from './useAiChat.ts';
import { answer, cells, connect, runCleanups, useAiChat } from './chatHook.testing.ts';

const SYSTEM = 'You build reports.';
const KEY = conversationKey({ variant: 'hook', system: SYSTEM });
const REPORT: ToolCall = { id: 'r1', name: 'report', arguments: { year: 2026 } };

const asking = (calls: ToolCall[]): ChatResponse => (
  { message: { role: 'assistant', content: 'Building.', toolCalls: calls }, finishReason: 'toolCalls', model: 'm' });

// A page's tab, whose sessionStorage the test reads and writes in the map it returns.
function openTab(t: { after: (cleanup: () => void) => void }): Map<string, string> {
  const values = new Map<string, string>();
  const sessionStorage = {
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

function session(...answers: ((request: ChatRequest) => ChatResponse)[]) {
  const requests: ChatRequest[] = [];
  const played: ProviderSession = { providerId: 'aiwallet', model: 'm', chat: async (request) => {
    requests.push(request);
    return answers[requests.length - 1](request);
  } };
  return { session: played, requests };
}

// The shop's report tool, which runs until the page goes, and whose source resumes a call with `resumed` when given.
function source(resumed?: (callId: string, options: ToolResumeOptions) => Promise<string> | null) {
  const runs: ToolCallOptions[] = [];
  const tools: ToolSource = {
    listTools: async () => [{ name: 'report', description: 'Build the report', inputSchema: {} }],
    callTool: (_name, _args, options = {}) => {
      runs.push(options);
      return new Promise(() => {});
    },
    ...(resumed && {
      resume: (_name: string, callId: string, options: ToolResumeOptions = {}) => resumed(callId, options),
    }),
  };
  return { tools, runs };
}

interface Kept {
  exchanges: { role: string; toolCallId?: string; content?: unknown }[][];
}

const keptOf = (tab: Map<string, string>) => JSON.parse(tab.get(KEY)!) as Kept;
const toolMessages = (kept: Kept) => kept.exchanges.flat().filter(({ role }) => role === 'tool');


test('a page that loads while a call runs asks its source for the result and runs the tool once', async (t) => {
  const tab = openTab(t);
  const first = session(() => asking([REPORT]));
  const before = source(() => null);
  connect(first.session);
  const page = useRenderedChat({ system: SYSTEM, tools: before.tools });
  await settle();
  void page.send('Build the yearly report');
  await settle();
  const left = tab.get(KEY)!;
  assert.deepEqual(toolMessages(keptOf(tab)), [], 'the call waits for its result');
  assert.equal(before.runs[0].callId, 'r1');
  const { conversationId } = JSON.parse(left) as { conversationId?: string };
  assert.match(conversationId ?? '', /^[\da-f]{24}$/, 'the tab keeps the conversation with its id');
  assert.equal(before.runs[0].conversationId, conversationId, 'the call names the conversation the tab keeps');

  const second = session((request) => answer(request, 'Here is the yearly report.'));
  const asked: [string, string | undefined][] = [];
  const after = source((callId, options) => {
    asked.push([callId, options.conversationId]);
    return Promise.resolve('Report: 12 pages');
  });
  connect(second.session);
  tab.set(KEY, left);
  useRenderedChat({ system: SYSTEM, tools: after.tools });
  await settle();
  useRenderedChat({ system: SYSTEM, tools: after.tools });
  await settle();
  await settle();
  assert.deepEqual(asked, [['r1', conversationId]], 'the next page asks for the call of the same conversation');
  assert.deepEqual(after.runs, [], 'the tool does not run again');
  const read = second.requests[0].messages.filter(({ role }) => role === 'tool').map(({ content }) => String(content));
  assert.equal(read.length, 1);
  assert.match(read[0], /Report: 12 pages/);
  const turns = cells.values[5] as ChatTurn[];
  assert.equal(turns.at(-1)?.answer.endsWith('Here is the yearly report.'), true);
  assert.equal(turns.at(-1)?.tools[0].result, 'Report: 12 pages');
});

test('a chat that leaves the page leaves the call waiting, stopped for another reason than Stop', async (t) => {
  const tab = openTab(t);
  const first = session(() => asking([REPORT]));
  const before = source(() => null);
  connect(first.session);
  const page = useRenderedChat({ system: SYSTEM, tools: before.tools });
  await settle();
  void page.send('Build the yearly report');
  await settle();
  connect(session(() => answer({} as ChatRequest, 'unused')).session);
  await settle();
  const reason: unknown = before.runs[0].signal?.reason;
  assert.equal(before.runs[0].signal?.aborted, true);
  assert.equal(reason instanceof DOMException && reason.name === 'AbortError', false, 'leaving is not a Stop');
  assert.deepEqual(toolMessages(keptOf(tab)), [], 'no interrupted result is kept for the call');
});

// What an earlier page kept as it left while the report ran, answered by the wallet unless `fields` say otherwise.
const leftRunning = (fields: object = {}) => JSON.stringify({
  format: 2, account: null, open: false,
  turns: [{ question: 'Build the yearly report', answer: 'Building.', tools: [], stopped: true }],
  exchanges: [[
    { role: 'user', content: 'Build the yearly report' },
    { role: 'assistant', content: 'Building.', toolCalls: [REPORT] },
  ]],
  ...fields,
});

test('a page whose source has no resume gives a call left running the interrupted result', async (t) => {
  const tab = openTab(t);
  tab.set(KEY, leftRunning());
  const later = session((request) => answer(request, 'I cannot tell yet.'));
  connect(later.session);
  const plain = source();
  const chat = useRenderedChat({ system: SYSTEM, tools: plain.tools });
  await settle();
  useRenderedChat({ system: SYSTEM, tools: plain.tools });
  await settle();
  await chat.send('Is it ready?');
  const read = later.requests[0].messages.filter(({ role }) => role === 'tool').map(({ content }) => String(content));
  assert.equal(read.length, 1);
  assert.match(read[0], /interrupted/);
  assert.deepEqual(plain.runs, []);
});

test('a page the free answers answer asks the source for the result of their conversation\'s waiting call',
  async (t) => {
    const tab = openTab(t);
    tab.set(KEY, leftRunning({ account: 'tensorpass', free: true }));
    const later = session((request) => answer(request, 'Here is the yearly report.'));
    connect(later.session);
    const { client } = cells.context as { client: AiConnect & { state: ConnectionState } };
    client.state = { status: 'noWallet', free: { session: later.session, left: 2 } };
    Object.assign(client, { settledState: async () => client.state });
    const asked: string[] = [];
    const after = source((callId) => {
      asked.push(callId);
      return Promise.resolve('Report: 12 pages');
    });
    useRenderedChat({ system: SYSTEM, tools: after.tools });
    await settle();
    useRenderedChat({ system: SYSTEM, tools: after.tools });
    await settle();
    await settle();
    assert.deepEqual(asked, ['r1']);
    const read = later.requests[0].messages.filter(({ role }) => role === 'tool').map(({ content }) => String(content));
    assert.equal(read.length, 1, 'the model reads the result, not a call without one');
    assert.match(read[0], /Report: 12 pages/);
  });
