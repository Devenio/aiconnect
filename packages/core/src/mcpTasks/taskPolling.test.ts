// A task of a server that pushes no state of it, as FastMCP's (taskPolling.ts): the client asks for it at the server's
// interval until it ends, over real HTTP (taskServers.testing.ts).

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { McpToolSource } from '../mcpToolSource.ts';
import { listening, modernTaskServer } from './taskServers.testing.ts';

const INTERRUPTED = 'Tool error: This action was interrupted. Its outcome is unknown; check before doing it again.';
const INTERVAL_MS = 300;

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const pollingServer = (options = {}) => modernTaskServer(
  { pushesNothing: true, pollIntervalMs: INTERVAL_MS, ...options },
);

test('a task of a server that pushes nothing is asked for at the server\'s interval until its result', async (t) => {
  const server = pollingServer();
  const call = new McpToolSource(await listening(server.http, t)).callTool('report', {});
  await server.created;
  await wait(INTERVAL_MS * 2.5);
  const asked = server.gets();
  assert.ok(asked >= 2 && asked <= 4, `${asked} reads in 2.5 intervals`);
  server.finish('The order is placed');
  assert.equal(await call, 'The order is placed');
  assert.equal(server.runs(), 1);
});

test('a task that fails between two reads reads to the model as a tool error', async (t) => {
  const server = pollingServer();
  const call = new McpToolSource(await listening(server.http, t)).callTool('report', {});
  await server.created;
  await wait(50);
  server.fail('The book is out of stock');
  assert.match(String(await call), /^Tool error: .*The book is out of stock/);
});

test('Stop between two reads cancels the task and ends the reads', async (t) => {
  const server = pollingServer();
  const stop = new AbortController();
  const source = new McpToolSource(await listening(server.http, t));
  const call = source.callTool('report', {}, { signal: stop.signal });
  const taskId = await server.created;
  await wait(50);
  stop.abort();
  await assert.rejects(call, { name: 'AbortError' });
  const asked = server.gets();
  await wait(INTERVAL_MS * 2);
  assert.deepEqual(server.cancels(), [taskId]);
  assert.equal(server.gets(), asked);
});

test('a task the server forgot between two reads leaves the outcome unknown', async (t) => {
  const server = pollingServer();
  const call = new McpToolSource(await listening(server.http, t)).callTool('report', {});
  await server.created;
  await wait(50);
  server.forget();
  assert.equal(await call, INTERRUPTED);
  assert.equal(server.runs(), 1);
});

test('a task past its time to live is asked for no more, and its outcome is unknown', async (t) => {
  const server = pollingServer({ ttlMs: 500 });
  assert.equal(await new McpToolSource(await listening(server.http, t)).callTool('report', {}), INTERRUPTED);
  const asked = server.gets();
  await wait(INTERVAL_MS * 2);
  assert.equal(server.gets(), asked);
});

for (const [lost, outcome] of [[6, 'Done after the outage'], [7, INTERRUPTED]] as const) {
  test(`${lost} reads in a row that do not reach the server give: ${outcome}`, async (t) => {
    const server = pollingServer({ pollIntervalMs: 0 });
    let failures = 0;
    const source = new McpToolSource(await listening(server.http, t), 'reports', {
      fetch: (url, init) => {
        if (failures > 0 && String(init?.body).includes('"tasks/get"')) {
          failures -= 1;
          return Promise.reject(new TypeError('fetch failed'));
        }
        return fetch(url, init);
      },
    });
    const call = source.callTool('report', {});
    await server.created;
    await wait(50);
    failures = lost;
    server.finish('Done after the outage');
    assert.equal(await call, outcome);
  });
}
