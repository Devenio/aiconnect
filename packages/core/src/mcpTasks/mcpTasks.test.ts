// A site's tool that its MCP server runs as a task (mcpToolSource.ts, mcpTasks/): the client follows the task to its
// end, records it under the conversation and the model's call id while it runs, resumes the call after a page that
// loaded again without running the tool again, cancels the task on the visitor's Stop, and leaves it running when the
// chat leaves the page.
// Servers of both revisions answer over real HTTP (taskServers.testing.ts), and the tab's sessionStorage is a map.

import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { McpToolSource } from '../mcpToolSource.ts';
import { TaskChannel } from './taskChannel.ts';
import { legacyTaskServer, listening, modernTaskServer, sessionedLegacyTaskServer } from './taskServers.testing.ts';

const INTERRUPTED = 'Tool error: This action was interrupted. Its outcome is unknown; check before doing it again.';
// The conversation the test's calls belong to, which each call and each resume names, as the conversation loop does.
const CHAT = { conversationId: 'aiconnect:chat:hook:books' };

type Context = { after: (fn: () => void) => void };

// The tab's sessionStorage, a map the test reads, which every source of the test shares, as the pages of a tab do.
function openTab(t: Context): Map<string, string> {
  const values = new Map<string, string>();
  const sessionStorage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key),
  };
  Object.assign(globalThis, { window: { sessionStorage } });
  t.after(() => Reflect.deleteProperty(globalThis, 'window'));
  return values;
}

async function sourceOn(url: string): Promise<McpToolSource> {
  const source = new McpToolSource(url);
  await source.listTools();
  return source;
}

// Lets the requests in flight reach the server.
const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

// Lets the notifications in flight on real HTTP arrive while the client's clock is mocked.
async function arrived(): Promise<void> {
  for (let turn = 0; turn < 5; turn += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

// The reason a chat that leaves the page stops its answer with: not the visitor's Stop.
const leftPage = () => new Error('The chat left the page');

// The signal of a page that the test leaves as it ends, so its wait for a task stops without cancelling it.
function pageLeftAtEnd(t: Context): AbortSignal {
  const page = new AbortController();
  t.after(() => page.abort(leftPage()));
  return page.signal;
}

const SERVERS = [['2026-07-28', modernTaskServer], ['2025-11-25', legacyTaskServer]] as const;

for (const [revision, serve] of SERVERS) {
  test(`a ${revision} task is followed to its result and recorded under its conversation and call id while it runs`,
    async (t) => {
      const tab = openTab(t);
      const server = serve();
      const source = await sourceOn(await listening(server.http, t));
      const call = source.callTool('report', {}, { ...CHAT, callId: 'c1' });
      const taskId = await server.created;
      await settle();
      assert.deepEqual([...tab.values()], [taskId]);
      const named = /^aiconnect:task:aiconnect%3Achat%3Ahook%3Abooks:http:\/\/127\.0\.0\.1:\d+\/mcp:c1$/;
      assert.match([...tab.keys()][0], named, 'the key names the conversation, the server and the call');
      server.finish('The report is ready');
      assert.equal(await call, 'The report is ready');
      assert.equal(tab.size, 0, 'the entry goes once the task ended');
      assert.equal(server.runs(), 1);
    });

  test(`a page that loads again resumes the ${revision} call and runs nothing again`, async (t) => {
    const tab = openTab(t);
    const server = serve();
    const url = await listening(server.http, t);
    const before = await sourceOn(url);
    void before.callTool('report', {}, { ...CHAT, callId: 'c1', signal: pageLeftAtEnd(t) }).catch(() => {});
    await server.created;
    await settle();
    const after = new McpToolSource(url);
    const resumed = after.resume('report', 'c1', CHAT);
    await settle();
    server.finish('The report is ready');
    assert.equal(await resumed, 'The report is ready');
    assert.equal(server.runs(), 1);
    await settle();
    assert.equal(tab.size, 0);
  });

  test(`Stop cancels the ${revision} task and forgets it, and a page that leaves lets it run`, async (t) => {
    const tab = openTab(t);
    const server = serve();
    const source = await sourceOn(await listening(server.http, t));
    const leaving = new AbortController();
    const left = source.callTool('report', {}, { ...CHAT, callId: 'c1', signal: leaving.signal });
    const taskId = await server.created;
    await settle();
    leaving.abort(leftPage());
    await assert.rejects(left);
    await settle();
    assert.deepEqual(server.cancels(), [], 'leaving cancels nothing');
    assert.deepEqual([...tab.values()], [taskId], 'the next page finds the task');
    const stop = new AbortController();
    const resumed = source.resume('report', 'c1', { ...CHAT, signal: stop.signal });
    await settle();
    stop.abort();
    await assert.rejects(resumed);
    await settle();
    assert.deepEqual(server.cancels(), [taskId]);
    assert.equal(tab.size, 0);
  });

  test(`a ${revision} task that fails reads to the model as a tool error`, async (t) => {
    openTab(t);
    const server = serve();
    const source = await sourceOn(await listening(server.http, t));
    const call = source.callTool('report', {}, { ...CHAT, callId: 'c1' });
    await server.created;
    await settle();
    server.fail('The archive is offline');
    assert.match(String(await call), /^Tool error: .*The archive is offline/);
  });

  test(`a ${revision} task the server forgot resumes as interrupted, and the tool does not run again`, async (t) => {
    openTab(t);
    const server = serve();
    const url = await listening(server.http, t);
    const before = await sourceOn(url);
    void before.callTool('report', {}, { ...CHAT, callId: 'c1', signal: pageLeftAtEnd(t) }).catch(() => {});
    await server.created;
    await settle();
    server.forget();
    assert.equal(await new McpToolSource(url).resume('report', 'c1', CHAT), INTERRUPTED);
    assert.equal(server.runs(), 1);
  });
}

test('a 2025-11-25 server with sessions resumes a page\'s call as interrupted, since its task belongs to the session',
  async (t) => {
    openTab(t);
    const server = sessionedLegacyTaskServer();
    const url = await listening(server.http, t);
    const before = await sourceOn(url);
    void before.callTool('report', {}, { ...CHAT, callId: 'c1', signal: pageLeftAtEnd(t) }).catch(() => {});
    await server.created;
    await settle();
    const after = await sourceOn(url);
    assert.equal(await after.resume('report', 'c1', CHAT), INTERRUPTED);
    assert.equal(server.runs(), 1);
  });

test('a call the source never started as a task resumes as null, at once and with no request', async (t) => {
  openTab(t);
  const server = modernTaskServer();
  const source = await sourceOn(await listening(server.http, t));
  assert.equal(source.resume('report', 'never-started', CHAT), null);
  assert.equal(server.runs(), 0);
});

const PAGES = { type: 'object', properties: { pages: { type: 'number' } }, required: ['pages'] };

test('a task\'s result is checked against the tool\'s output schema, and fails as an ordinary call\'s does',
  async (t) => {
    openTab(t);
    const cases = [
      { structured: { pages: 12 }, fails: null },
      { structured: undefined, fails: /has an output schema but did not return structured content/ },
      { structured: { pages: 'twelve' }, fails: /does not match the tool's output schema/ },
    ];
    for (const { structured, fails } of cases) {
      const server = modernTaskServer({ outputSchema: PAGES });
      const source = await sourceOn(await listening(server.http, t));
      const call = source.callTool('report', {});
      await server.created;
      await settle();
      server.finish('Report ready', structured);
      if (fails) {
        await assert.rejects(call, fails);
      } else {
        assert.match(String(await call), /"structuredContent":\{"pages":12\}/);
      }
    }
  });

test('a 2026-07-28 task followed on its subscription costs one tasks/get, read as the server acknowledged it',
  async (t) => {
    openTab(t);
    const server = modernTaskServer();
    const source = await sourceOn(await listening(server.http, t));
    const call = source.callTool('report', {});
    await server.created;
    await settle();
    await settle();
    server.finish('Done');
    assert.equal(await call, 'Done');
    assert.equal(server.gets(), 1);
  });

test('a dropped subscription opens again and reads the task once more, so a state sent meanwhile is not lost',
  async (t) => {
    openTab(t);
    const server = modernTaskServer();
    const source = await sourceOn(await listening(server.http, t));
    const call = source.callTool('report', {});
    await server.created;
    await settle();
    server.dropStreams();
    await settle();
    server.finish('Done after the drop');
    assert.equal(await call, 'Done after the drop');
    assert.equal(server.gets(), 2);
  });

// The failures of a request the server gave no answer to: a network that is down, a gateway whose server is, and an
// answer cut on its way.
const CUT_ANSWER = { status: 200, headers: { 'content-type': 'application/json' } };

const OUTAGES = [
  ['the network is down', () => Promise.reject(new TypeError('fetch failed'))],
  ['a gateway answers 503', () => Promise.resolve(new Response('Service Unavailable', { status: 503 }))],
  ['the answer is cut', () => Promise.resolve(new Response('{"jsonrpc":"2.0",', CUT_ANSWER))],
] as const;

for (const [outage, fail] of OUTAGES) {
  for (const method of ['subscriptions/listen', 'tasks/get']) {
    test(`a task is followed to its result when ${outage} for ${method} as its dropped stream opens again`,
      async (t) => {
        openTab(t);
        const server = modernTaskServer();
        let failures = 0;
        const source = new McpToolSource(await listening(server.http, t), 'reports', {
          fetch: (url, init) => {
            if (failures > 0 && String(init?.body).includes(`"${method}"`)) {
              failures -= 1;
              return fail();
            }
            return fetch(url, init);
          },
        });
        const call = source.callTool('report', {});
        await server.created;
        await settle();
        failures = 1;
        server.dropStreams();
        await settle();
        server.finish('Done after the outage');
        assert.equal(await call, 'Done after the outage');
        assert.equal(failures, 0);
        assert.equal(server.runs(), 1);
      });
  }
}

test('a server that stays out of reach is asked for the subscription six times more, then the outcome is unknown',
  async (t) => {
    openTab(t);
    const server = modernTaskServer();
    let listens = 0;
    const source = new McpToolSource(await listening(server.http, t), 'reports', {
      fetch: (url, init) => {
        if (String(init?.body).includes('"subscriptions/listen"')) {
          listens += 1;
          // Each attempt fails 40 seconds later, as a connection that times out does: no stream stayed open, so the
          // wait never starts the attempts again.
          mock.timers.tick(40_000);
          return Promise.reject(new TypeError('fetch failed'));
        }
        return fetch(url, init);
      },
    });
    await source.listTools();
    mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    t.after(() => mock.timers.reset());
    let outcome: unknown;
    void source.callTool('report', {}).then((result) => {
      outcome = result;
    });
    await server.created;
    for (let turn = 0; turn < 20 && outcome === undefined; turn += 1) {
      await arrived();
      mock.timers.tick(8_000);
    }
    await arrived();
    assert.equal(outcome, INTERRUPTED);
    assert.equal(listens, 7);
  });

test('a server that refuses the subscription leaves the outcome unknown and is asked nothing in a loop', async (t) => {
  openTab(t);
  const server = modernTaskServer({ refusesListen: true });
  const source = await sourceOn(await listening(server.http, t));
  assert.equal(await source.callTool('report', {}), INTERRUPTED);
  assert.equal(server.gets(), 0);
  assert.equal(server.runs(), 1);
});

test('a task past its time to live with no word from the server leaves the outcome unknown', async (t) => {
  openTab(t);
  const server = modernTaskServer({ ttlMs: 300 });
  const source = await sourceOn(await listening(server.http, t));
  assert.equal(await source.callTool('report', {}), INTERRUPTED);
  assert.equal(server.runs(), 1);
});

test('a call to a server that offers tasks keeps the 60 seconds that progress restarts, as any call does',
  async (t) => {
    openTab(t);
    const server = modernTaskServer({ holdsCalls: true });
    const source = await sourceOn(await listening(server.http, t));
    mock.timers.enable({ apis: ['setTimeout'] });
    t.after(() => mock.timers.reset());
    const call = source.callTool('report', {});
    const held = await server.held;
    for (let step = 1; step <= 9; step += 1) {
      mock.timers.tick(20_000);
      held.progress();
      await arrived();
    }
    held.answer('Built after three minutes of progress');
    assert.equal(await call, 'Built after three minutes of progress');
  });

test('a call to a server that offers tasks, silent for 60 seconds, is closed and its outcome unknown', async (t) => {
  openTab(t);
  const server = modernTaskServer({ holdsCalls: true });
  const source = await sourceOn(await listening(server.http, t));
  mock.timers.enable({ apis: ['setTimeout'] });
  t.after(() => mock.timers.reset());
  const call = source.callTool('report', {});
  const held = await server.held;
  mock.timers.tick(60_000);
  assert.equal(await call, INTERRUPTED);
  await held.closed;
  assert.equal(server.runs(), 1);
});

test('a request whose signal aborts while the task channel starts sends nothing and rejects', async () => {
  let sent = 0;
  const channel = new TaskChannel({
    url: new URL('https://mcp.example/mcp'),
    fetch: async () => {
      sent += 1;
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: 'task:1', result: {} }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    },
    clientInfo: { name: 'test', version: '0.1.0' },
    protocolVersion: '2026-07-28',
  });
  const transport = (channel as unknown as { transport: { start: () => Promise<void> } }).transport;
  let finishStart!: () => void;
  transport.start = () => new Promise<void>((resolve) => {
    finishStart = resolve;
  });
  const controller = new AbortController();
  const call = channel.request('tools/call', { name: 'report', arguments: {} }, { signal: controller.signal });
  controller.abort(new DOMException('Stopped by visitor', 'AbortError'));
  finishStart();
  await assert.rejects(call, { name: 'AbortError' });
  assert.equal(sent, 0);
});

