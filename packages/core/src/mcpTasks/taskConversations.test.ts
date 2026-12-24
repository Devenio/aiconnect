// The tasks an `McpToolSource` keeps in the tab belong to one conversation (taskRecord.ts). A call id is unique within
// one conversation alone, so on main at 9d8e164, 23 December 2026, the next conversation of the tab, or another chat of
// the page on the same server, resumed the task an earlier conversation left under the same call id. The records 0.1.26
// kept under the call id alone are read no more.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { McpToolSource } from '../mcpToolSource.ts';
import { listening, modernTaskServer } from './taskServers.testing.ts';

type Context = { after: (fn: () => void) => void };

// The tab's sessionStorage, a map the test reads, which every source of the test shares, as the pages of a tab do.
function openTab(t: Context): Map<string, string> {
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
  Object.assign(globalThis, { window: { sessionStorage } });
  t.after(() => Reflect.deleteProperty(globalThis, 'window'));
  return values;
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

// The signal of a page that the test leaves as it ends, so its wait for a task stops without cancelling it.
function pageLeftAtEnd(t: Context): AbortSignal {
  const page = new AbortController();
  t.after(() => page.abort(new Error('The chat left the page')));
  return page.signal;
}

// A page of the tab that started the call `call_0` of the conversation `conversationId` as a task, then went.
async function leftTask(t: Context, conversationId?: string) {
  const server = modernTaskServer();
  const url = await listening(server.http, t);
  const before = new McpToolSource(url);
  await before.listTools();
  const options = { callId: 'call_0', signal: pageLeftAtEnd(t), ...(conversationId && { conversationId }) };
  void before.callTool('report', {}, options).catch(() => {});
  await server.created;
  await settle();
  return { url, before };
}

test('the task one conversation left answers no call of another conversation with the same call id', async (t) => {
  const tab = openTab(t);
  const { url } = await leftTask(t, 'first-visitor-chat');
  const next = new McpToolSource(url);
  assert.equal(next.resume('report', 'call_0', { conversationId: 'next-visitor-chat' }), null);
  assert.equal(next.resume('report', 'call_0'), null, 'a call of no conversation finds none either');
  assert.equal(tab.size, 1, 'the first conversation keeps its task');
});

test('a call of no conversation records no task, so a loop of another one that shares the source resumes none',
  async (t) => {
    const tab = openTab(t);
    const { before } = await leftTask(t);
    assert.equal(tab.size, 0);
    const held = before.resume('report', 'call_0', { signal: pageLeftAtEnd(t) });
    held?.catch(() => {});
    assert.equal(held, null);
  });

test('a record 0.1.26 kept under the call id alone is dropped as the source starts and resumes nothing', async (t) => {
  const tab = openTab(t);
  const server = modernTaskServer();
  const url = await listening(server.http, t);
  tab.set(`aiconnect:mcp-task:${url}:call_0`, 'task-1');
  tab.set('aiconnect:mcp-task:https://other.example/mcp:call_0', 'task-9');
  const source = new McpToolSource(url);
  assert.deepEqual([...tab.keys()], ['aiconnect:mcp-task:https://other.example/mcp:call_0'],
    'the source drops the records of its own server');
  assert.equal(source.resume('report', 'call_0', { conversationId: 'next-visitor-chat' }), null);
  assert.equal(source.resume('report', 'call_0'), null);
  assert.equal(server.runs(), 0);
});

test('forgetting a conversation drops the tasks the tab kept for it and keeps the others', async (t) => {
  const { forgetConversationTasks } = await import('./taskRecord.ts');
  const tab = openTab(t);
  await leftTask(t, 'first-visitor-chat');
  await leftTask(t, 'returns-desk-chat');
  assert.equal(tab.size, 2);
  forgetConversationTasks('first-visitor-chat');
  assert.deepEqual([...tab.keys()].map((key) => key.split(':')[2]), ['returns-desk-chat']);
});
