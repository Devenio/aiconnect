// The local connection to the TensorPass app on Android against a played app (playedApp.testing.ts): the hand
// over, the scan of the ports and the proofs it checks, the sealed frames, the time limits of an app that declares
// liveness, and the page's freeze, resume and reload. The origin binding and its landing are tested in
// originBinding.test.ts, and the transition to protocol 2 in protocolOneTransition.test.ts.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { WalletRequestError } from '../walletProvider.ts';
import type { ChatEvent } from '../walletProvider.ts';
import { fromBase64url, toBase64url } from './frameCipher.ts';
import { LOCAL_PORTS } from './localPorts.ts';
import { LocalConnection, localConnection } from './localConnection.ts';
import { SESSION_LIFETIME_MS } from './localSession.ts';
import {
  anotherTab, BINDING_KEY, handedOver, INTENT, memoryStorage, PAGE, playedAddress, playedPermission, settledYet, setup,
} from './playedApp.testing.ts';
import { FIRST_EVENT_WAIT_MS } from './requestLiveness.ts';

test('a second Use TensorPass before the app connects reuses the session, and a later tap starts another', async () => {
  const { app, connection } = setup();
  const [first, second] = await Promise.all([connection.handOver(PAGE), connection.handOver(PAGE)]);
  assert.equal(second, first);
  assert.equal(await connection.handOver(PAGE), first);
  app.handedOver(first);
  await connection.connect();
  const third = await connection.handOver(PAGE);
  assert.notEqual(third, first);
  assert.match(third, INTENT);
});

test('a session no app greeted is not handed again: the next Use TensorPass starts another', async () => {
  const { app, connection } = setup();
  app.plays = {};
  const first = await connection.handOver(PAGE);
  assert.equal(await connection.connect(), null);
  const second = await connection.handOver(PAGE);
  assert.notEqual(second, first);
  assert.match(second, INTENT);
});

test('Use TensorPass makes the tab\'s session and the intent address of the app, with no fallback', async () => {
  const { connection, storage, siteStorage } = setup();
  const address = await connection.handOver(PAGE);
  const [, url, session, key, binding] = INTENT.exec(address) ?? [];
  assert.equal(decodeURIComponent(url), PAGE);
  assert.equal(fromBase64url(session).length, 16);
  assert.equal(fromBase64url(key).length, 65);
  assert.equal(binding, JSON.parse(siteStorage.getItem(BINDING_KEY)!).id);
  assert.doesNotMatch(address, /fallback/i);
  const stored = JSON.parse(storage.getItem('tensorpass.localConnection')!);
  assert.deepEqual([stored.id, stored.key, stored.jwk.crv], [session, key, 'P-256']);
});

test('another tap while the app has not answered rewrites the handed over return path and draft', async () => {
  let now = 1_000;
  const { connection, siteStorage, storage } = setup({ now: () => now });
  const first = await connection.handOver(PAGE, 'First question');
  now = 2_000;
  const second = await connection.handOver('https://shop.example/orders?q=tea#latest', '  Second question  ');
  const [, pageUrl, session] = INTENT.exec(second)!;
  assert.equal(session, INTENT.exec(first)?.[2]);
  assert.equal(decodeURIComponent(pageUrl), 'https://shop.example/orders?q=tea#latest');
  const handed = JSON.parse(siteStorage.getItem('tensorpass.localConnection.handed')!) as
    Record<string, Record<string, unknown>>;
  assert.deepEqual(
    [handed[session].returnPath, handed[session].draft, handed[session].alive],
    ['/orders?q=tea#latest', 'Second question', 2_000],
  );
  const stored = JSON.parse(storage.getItem('tensorpass.localConnection')!) as Record<string, unknown>;
  assert.equal(stored.returnPath, undefined);
  assert.equal(stored.draft, undefined);
});

test('the hand over address leaves the return path and draft out of the intent', async () => {
  const { connection } = setup();
  const address = await connection.handOver(PAGE, 'Where is my order?');
  assert.match(address, INTENT);
  assert.equal(address.includes(encodeURIComponent('Where is my order?')), false);
  assert.equal(address.includes('returnPath'), false);
  assert.equal(address.includes('draft'), false);
});

test('a browser without the site\'s storage hands over and lands without a kept session', async () => {
  const { app, env } = setup({ bound: false });
  const connection = new LocalConnection({ ...env, siteStorage: null });
  const address = await connection.handOver(PAGE, 'Where is my order?');
  assert.match(address, INTENT);
  app.handedOver(address);
  const landed = anotherTab({ ...env, siteStorage: null }, app.landing!);
  assert.deepEqual(landed.tab.address.navigated, []);
  assert.equal(landed.tab.address.href, 'https://shop.example/');
  assert.equal(await landed.connection.connect(), null);
  assert.equal(landed.connection.takeDraft(), null);
  assert.equal(app.sockets.length, 0);
});

test('a landing whose return navigation throws stays on the home page and connects there', async () => {
  const { app, env, connection } = setup({ bound: false });
  app.handedOver(await connection.handOver(PAGE, 'Where is my order?'));
  const landing = app.landing!;
  const address = playedAddress(landing);
  const attempted: string[] = [];
  address.navigate = (destination) => {
    attempted.push(destination);
    throw new Error('navigation blocked');
  };
  const landed = new LocalConnection({ ...env, storage: memoryStorage(), address });
  const page = Object.assign(new EventTarget(), {
    document: Object.assign(new EventTarget(), { visibilityState: 'visible' }),
  });
  assert.doesNotThrow(() => landed.watch(page as unknown as Window));
  assert.deepEqual(attempted, [PAGE]);
  assert.deepEqual(address.navigated, []);
  assert.equal(address.href, 'https://shop.example/');
  assert.equal(address.later.length, 1);
  address.href = landing;
  address.runLater();
  assert.equal(address.href, 'https://shop.example/');
  assert.equal((await landed.connect())?.host, 'local');
  assert.equal(app.bindings.size, 1);
  assert.equal(landed.takeDraft(), 'Where is my order?');
  assert.equal(landed.takeDraft(), null);
});

test('a tab without a session opens no socket', async () => {
  const { app, connection } = setup();
  assert.equal(await connection.connect(), null);
  assert.equal(app.sockets.length, 0);
});

test('the page tries the ports in order, each with a challenge of its own, and keeps the first app of protocol 2',
  async () => {
    const { app, connection, storage } = await handedOver();
    app.plays = { [LOCAL_PORTS[0]]: 'refuse', [LOCAL_PORTS[1]]: 'protocol1', [LOCAL_PORTS[2]]: 'greet' };
    const wallet = await connection.connect();
    assert.equal(wallet?.host, 'local');
    assert.equal(wallet?.isAIWallet, true);
    const session = JSON.parse(storage.getItem('tensorpass.localConnection')!).id;
    const urls = app.sockets.map((socket) => new URL(socket.url));
    assert.deepEqual(urls.map((url) => `${url.origin}${url.pathname}?session=${url.searchParams.get('session')}`),
      LOCAL_PORTS.slice(0, 3).map((port) => `ws://127.0.0.1:${port}/tensorpass?session=${session}`));
    const challenges = urls.map((url) => fromBase64url(url.searchParams.get('challenge')!));
    assert.deepEqual(challenges.map((challenge) => challenge.length), [16, 16, 16]);
    assert.equal(new Set(challenges.map((challenge) => toBase64url(challenge))).size, 3);
    // The hello of protocol 1 on the second port proves nothing, so the app that proves the session wins.
    assert.equal(app.sockets[1].closed, true);
    assert.deepEqual(app.sockets[1].sent, []);
  });

test('another app greeting on the first port is not taken for the app, which the page finds on the next', async () => {
  const { app, connection } = await handedOver();
  app.plays = { [LOCAL_PORTS[0]]: 'squat', [LOCAL_PORTS[1]]: 'greet' };
  const wallet = (await connection.connect())!;
  assert.equal(app.sockets[0].closed, true);
  assert.deepEqual(app.sockets[0].sent, []);
  assert.equal(new URL(app.socket.url).port, String(LOCAL_PORTS[1]));
  const status = wallet.request('status');
  const { request } = await app.read() as { request: { id: string } };
  await app.reply({ event: { id: request.id, kind: 'result', result: { connected: true } } });
  assert.deepEqual(await status, { connected: true });
});

test('a hello the app made on another port or for another socket, or with no proof, does not prove the app',
  async () => {
    const { app, connection } = await handedOver();
    app.plays = {
      [LOCAL_PORTS[0]]: 'relay', [LOCAL_PORTS[1]]: 'replay', [LOCAL_PORTS[2]]: 'bare', [LOCAL_PORTS[3]]: 'greet',
    };
    assert.equal((await connection.connect())?.host, 'local');
    assert.deepEqual(app.sockets.map((socket) => socket.closed), [true, true, true, false]);
    assert.deepEqual(app.sockets.slice(0, 3).map((socket) => socket.sent), [[], [], []]);
  });

test('an app that declares liveness and stays silent on a chat fails it after 10 seconds, and its socket closes',
  async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { app, connection } = await handedOver();
    app.liveness = true;
    const wallet = (await connection.connect())!;
    const chat = wallet.request('chat', { messages: [] });
    const { request } = await app.read() as { request: { id: string } };
    t.mock.timers.tick(FIRST_EVENT_WAIT_MS - 1);
    assert.equal(await settledYet(chat), false);
    t.mock.timers.tick(1);
    await assert.rejects(chat, (error: WalletRequestError) => error.status === 503 && error.reason === 'interrupted'
      && error.code === 'wallet_stopped');
    assert.deepEqual(await app.read(), { cancel: request.id });
    assert.equal(app.socket.closed, true);
  });

test('the app of protocol 1, and an app of protocol 2 that declares no liveness, keep a chat through 3 silent minutes',
  async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    for (const play of ['protocol1', 'greet'] as const) {
      const { app, connection } = await handedOver();
      app.plays = { [LOCAL_PORTS[0]]: play };
      const wallet = (await connection.connect())!;
      const chat = wallet.request('chat', { messages: [] });
      const { request } = await app.read() as { request: { id: string } };
      t.mock.timers.tick(3 * 60_000);
      assert.equal(await settledYet(chat), false);
      await app.reply({ event: { id: request.id, kind: 'result', result: { text: 'Piranesi.' } } });
      assert.deepEqual(await chat, { text: 'Piranesi.' });
      assert.equal(app.socket.closed, false);
    }
  });

test('a port that takes the connection and never answers costs 5 seconds once the browser allows the loopback',
  async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { permissions } = playedPermission('granted');
    const { app, connection } = await handedOver({ permissions });
    app.plays = { [LOCAL_PORTS[0]]: 'stall', [LOCAL_PORTS[1]]: 'greet' };
    const connecting = connection.connect();
    await app.socketCount(1);
    await new Promise(setImmediate);
    t.mock.timers.tick(5_000);
    assert.equal((await connecting)?.host, 'local');
    assert.equal(new URL(app.socket.url).port, String(LOCAL_PORTS[1]));
  });

test('while Chrome asks the visitor, the first socket waits, and the limit starts once the visitor allows',
  async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { permissions, change } = playedPermission('prompt');
    const { app, connection } = await handedOver({ permissions });
    app.plays = { [LOCAL_PORTS[0]]: 'stall', [LOCAL_PORTS[1]]: 'greet' };
    const connecting = connection.connect();
    await app.socketCount(1);
    await new Promise(setImmediate);
    t.mock.timers.tick(60_000);
    await new Promise(setImmediate);
    assert.deepEqual([app.sockets.length, app.socket.closed], [1, false]);
    change('granted');
    t.mock.timers.tick(5_000);
    assert.equal((await connecting)?.host, 'local');
    assert.equal(app.sockets.length, 2);
  });

test('a request and a streamed chat travel in sealed frames numbered from 1', async () => {
  const { app, connection } = await handedOver();
  const wallet = (await connection.connect())!;
  const status = wallet.request('status');
  const { request } = await app.read() as { request: { id: string; method: string } };
  assert.equal(request.method, 'status');
  await app.reply({ event: { id: request.id, kind: 'result', result: { connected: true, providerName: 'Claude' } } });
  assert.deepEqual(await status, { connected: true, providerName: 'Claude' });

  const events: ChatEvent[] = [];
  const params = { messages: [{ role: 'user', content: 'A book about the sea?' }] };
  const chat = wallet.request('chat', params, (event) => events.push(event));
  const asked = (await app.read() as { request: { id: string; params: unknown } }).request;
  assert.deepEqual(asked.params, params);
  await app.reply({ event: { id: asked.id, kind: 'start', providerName: 'Claude', model: 'sonnet' } });
  await app.reply({ event: { id: asked.id, kind: 'text', delta: 'The Old Man ' } });
  await app.reply({ event: { id: asked.id, kind: 'text', delta: 'and the Sea' } });
  await app.reply({ event: { id: asked.id, kind: 'result', result: { text: 'The Old Man and the Sea' } } });
  assert.deepEqual(await chat, { text: 'The Old Man and the Sea' });
  assert.deepEqual(events.map((event) => event.kind === 'text' ? event.delta : event.kind),
    ['start', 'The Old Man ', 'and the Sea']);
});

test('an error answer keeps its status, reason and code, and a link notice reaches the listeners', async () => {
  const { app, connection } = await handedOver();
  const wallet = (await connection.connect())!;
  const linked = new Promise((resolve) => wallet.onLink(resolve));
  assert.deepEqual(await app.read(), { listening: true });
  const connect = wallet.request('connect');
  const { request } = await app.read() as { request: { id: string } };
  await app.reply({ event: { id: request.id, kind: 'error', message: 'Declined', status: 403, reason: 'declined' } });
  await assert.rejects(connect, (error: WalletRequestError) => error.status === 403 && error.reason === 'declined');
  const chat = wallet.request('chat', { messages: [] });
  const { request: asked } = await app.read() as { request: { id: string } };
  const inactive = { message: 'Your TensorPass plan is not active.', status: 402, code: 'plan_inactive' };
  await app.reply({ event: { id: asked.id, kind: 'error', ...inactive } });
  await assert.rejects(chat, (error: WalletRequestError) => error.status === 402 && error.code === 'plan_inactive');
  await app.reply({ notice: { kind: 'link', link: { connected: true, providerName: 'Gemini' } } });
  assert.deepEqual(await linked, { connected: true, providerName: 'Gemini' });
});

test('an aborted request sends its cancel, and a dictation sends its frames and its end', async () => {
  const { app, connection } = await handedOver();
  const wallet = (await connection.connect())!;
  const controller = new AbortController();
  const chat = wallet.request('chat', { messages: [] }, undefined, controller.signal);
  const { request } = await app.read() as { request: { id: string } };
  controller.abort(new Error('stopped'));
  await assert.rejects(chat, /stopped/);
  assert.deepEqual(await app.read(), { cancel: request.id });

  const session = wallet.dictate!({ language: 'fr-FR' }, () => undefined);
  const dictation = (await app.read() as { request: { id: string; method: string } }).request;
  assert.equal(dictation.method, 'dictate');
  session.sendFrame(Int16Array.from([1, -1]));
  assert.deepEqual(await app.read(), { frame: dictation.id, pcm: 'AQD//w==' });
  const transcript = session.finish();
  assert.deepEqual(await app.read(), { finish: dictation.id });
  await app.reply({ event: { id: dictation.id, kind: 'result', result: { text: 'bonjour' } } });
  assert.equal(await transcript, 'bonjour');
});

test('a frame out of order closes the socket and ends the waiting request as a stopped wallet', async () => {
  const { app, connection } = await handedOver();
  const wallet = (await connection.connect())!;
  const status = wallet.request('status');
  const { request } = await app.read() as { request: { id: string } };
  // The app's ready frame was its frame 1 and the next is 2.
  await app.reply({ event: { id: request.id, kind: 'text', delta: 'x' } }, 3);
  await assert.rejects(status, (error: WalletRequestError) => error.status === 503 && error.reason === 'interrupted');
  assert.equal(app.socket.closed, true);
});

test('a tampered frame closes the socket', async () => {
  const { app, connection } = await handedOver();
  const wallet = (await connection.connect())!;
  const status = wallet.request('status');
  await app.read();
  app.socket.deliver('AAECAwQFBgcICQoLFQBjZ-5416XiJKOJ1OXn8X6da05cKrA1-ojiVbyeydQQjrFraL3SES0ybszz69mkVNpOskVf3j');
  await assert.rejects(status, WalletRequestError);
  assert.equal(app.socket.closed, true);
});

test('after a reload the page connects again with the session its tab kept', async () => {
  const { app, connection, env } = await handedOver();
  await connection.connect();
  app.socket.close();
  const reloaded = new LocalConnection({ ...env, now: () => 2_000 });
  const wallet = (await reloaded.connect())!;
  const status = wallet.request('status');
  const { request } = await app.read() as { request: { id: string } };
  await app.reply({ event: { id: request.id, kind: 'result', result: { connected: false } } });
  assert.deepEqual(await status, { connected: false });
  assert.equal(app.sockets.length, 2);
});

test('a session no app answered for 5 minutes is forgotten, and a younger one is kept', async () => {
  let now = 1_000;
  const { app, connection, storage } = await handedOver({ now: () => now });
  app.plays = {};
  now += SESSION_LIFETIME_MS;
  assert.equal(await connection.connect(), null);
  assert.notEqual(storage.getItem('tensorpass.localConnection'), null);
  now += 1;
  assert.equal(await connection.connect(), null);
  assert.equal(storage.getItem('tensorpass.localConnection'), null);
});

test('the page connects when it becomes visible and announces the wallet as wallets announce themselves', async () => {
  const { app, connection } = await handedOver();
  app.plays = {};
  const page = Object.assign(new EventTarget(), {
    document: Object.assign(new EventTarget(), { visibilityState: 'hidden' }),
  });
  connection.watch(page as unknown as Window);
  // The scan watch starts on load finds no app yet.
  assert.equal(await connection.connect(), null);
  app.plays = { [LOCAL_PORTS[0]]: 'greet' };
  const announced = new Promise((resolve) => page.addEventListener('aiwallet:announce', (event) => {
    resolve((event as CustomEvent).detail);
  }));
  page.document.visibilityState = 'visible';
  page.document.dispatchEvent(new Event('visibilitychange'));
  assert.equal(await announced, connection.provider);
});

test('a tab Chrome froze drops its socket, opens none while frozen, and connects again once resumed', async () => {
  const { app, connection } = await handedOver();
  const page = Object.assign(new EventTarget(), {
    document: Object.assign(new EventTarget(), { visibilityState: 'visible' }),
  });
  connection.watch(page as unknown as Window);
  await connection.connect();
  const first = app.socket;
  page.document.visibilityState = 'hidden';
  page.document.dispatchEvent(new Event('visibilitychange'));
  page.document.dispatchEvent(new Event('freeze'));
  assert.equal(first.closed, true);
  // Chrome gives the tab back visible before it resumes it, as Chrome 155 does on Android.
  page.document.visibilityState = 'visible';
  page.document.dispatchEvent(new Event('visibilitychange'));
  assert.equal(app.sockets.length, 1);
  const announced = new Promise((resolve) => page.addEventListener('aiwallet:announce', (event) => {
    resolve((event as CustomEvent).detail);
  }));
  page.document.dispatchEvent(new Event('resume'));
  assert.equal(await announced, connection.provider);
  assert.equal(app.sockets.length, 2);
  assert.equal(app.socket.closed, false);
});

test('a page whose browser blocks storage holds no connection', (t) => {
  // Chrome with the site's cookies blocked, and a sandboxed iframe, throw as the page reads its storage.
  const page = Object.assign(new EventTarget(), { crypto: globalThis.crypto, navigator: {} });
  Object.defineProperty(page, 'sessionStorage', {
    get: () => {
      throw new DOMException('Access is denied for this document.', 'SecurityError');
    },
  });
  Object.defineProperty(globalThis, 'window', { value: page, configurable: true, writable: true });
  t.after(() => delete (globalThis as Record<string, unknown>).window);
  assert.equal(localConnection(), null);
});

test('the local connection stays with its window and a new window gets its own', (t) => {
  const makePage = () => Object.assign(new EventTarget(), {
    sessionStorage: memoryStorage(),
    localStorage: memoryStorage(),
    crypto: globalThis.crypto,
    navigator: {},
  });
  Object.defineProperty(globalThis, 'window', { value: makePage(), configurable: true, writable: true });
  t.after(() => delete (globalThis as Record<string, unknown>).window);
  const first = localConnection();
  assert.notEqual(first, null);
  assert.equal(localConnection(), first);
  Object.defineProperty(globalThis, 'window', { value: makePage(), configurable: true, writable: true });
  const second = localConnection();
  assert.notEqual(second, null);
  assert.notEqual(second, first);
});
