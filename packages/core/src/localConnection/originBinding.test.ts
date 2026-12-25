// The site's origin binding with the TensorPass app against a played app (playedApp.testing.ts): the hand over
// names the binding the page made, the app's landing in another tab of the site takes the session with the one time
// code and gives the binding, which the first tab then proves, and a page whose proof the app cannot check is
// refused, as is a landing that names a session this browser never handed over.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomBytes, toBase64url } from './frameCipher.ts';
import { LocalConnection } from './localConnection.ts';
import {
  anotherTab, BINDING_KEY, handedOver, INTENT, PAGE, playedAddress, setup,
} from './playedApp.testing.ts';

test('a site with no binding makes one at its first hand over, and the app\'s landing in another tab proves its code '
  + 'and gives that binding, with which the first tab connects', async () => {
  const { app, env, siteStorage, connection } = await handedOver({ bound: false });
  const [, , session, , binding] = INTENT.exec(await connection.handOver(PAGE)) ?? [];
  assert.equal(binding, JSON.parse(siteStorage.getItem(BINDING_KEY)!).id);
  assert.match(app.landing!, new RegExp(`^https://shop\\.example/#tensorpass-bind=${session}\\.`));

  const landed = anotherTab(env, app.landing!);
  assert.deepEqual(landed.tab.address.navigated, [PAGE]);
  assert.equal(landed.tab.address.href, PAGE);
  // The departing landing page connects nothing, so the destination proves the one time code.
  assert.equal(await landed.connection.connect(), null);
  assert.equal(app.sockets.length, 0);
  const destination = new LocalConnection({ ...landed.tab, address: playedAddress(PAGE) });
  assert.equal((await destination.connect())?.host, 'local');
  const kept = JSON.parse(siteStorage.getItem(BINDING_KEY)!);
  assert.deepEqual([...app.bindings.keys()], [binding]);
  assert.equal(kept.id, binding);
  assert.equal(toBase64url(app.bindings.get(kept.id)!), kept.secret);
  assert.equal(JSON.parse(landed.tab.storage.getItem('tensorpass.localConnection')!).code, undefined);

  // The app closes the landing's socket once it kept the binding, and the tab that handed over takes the session.
  app.socket.close();
  assert.equal((await connection.connect())?.host, 'local');
  const next = await connection.handOver(PAGE);
  assert.equal(INTENT.exec(next)?.[4], kept.id);
});

test('a session the app took through its binding leaves no copy for a landing in the site\'s storage', async () => {
  const { connection, siteStorage } = await handedOver();
  assert.notEqual(siteStorage.getItem('tensorpass.localConnection.handed'), null);
  await connection.connect();
  assert.equal(siteStorage.getItem('tensorpass.localConnection.handed'), null);
});

test('the landing takes a session once: the code\'s fragment leaves the address, and a second landing of the '
  + 'same session finds none', async () => {
  const { app, env, siteStorage } = await handedOver({ bound: false });
  const landing = app.landing!;
  anotherTab(env, landing);
  assert.equal(siteStorage.getItem('tensorpass.localConnection.handed'), null);
  const again = anotherTab(env, landing);
  assert.equal(again.tab.address.href, 'https://shop.example/');
  assert.equal(await again.connection.connect(), null);
});

test('a router that writes the landing\'s fragment back after the page took it, as Next.js does as it hydrates, '
  + 'sees it dropped again, and a fragment the site sets afterwards stays', async () => {
  const { app, env, connection } = setup({ bound: false });
  app.handedOver(await connection.handOver('https://shop.example/'));
  const landing = app.landing!;
  const landed = anotherTab(env, landing);
  assert.deepEqual(landed.tab.address.navigated, []);
  assert.equal(landed.tab.address.href, 'https://shop.example/');
  assert.equal(landed.tab.address.later.length, 1);
  landed.tab.address.href = landing;
  landed.tab.address.runLater();
  assert.equal(landed.tab.address.href, 'https://shop.example/');
  landed.tab.address.href = 'https://shop.example/#reviews';
  landed.tab.address.runLater();
  assert.equal(landed.tab.address.href, 'https://shop.example/#reviews');
});

test('a page without a landing watches no address', () => {
  const { env } = setup({ bound: false });
  const plain = anotherTab(env, 'https://shop.example/books#reviews');
  assert.equal(plain.tab.address.later.length, 0);
  assert.equal(plain.tab.address.href, 'https://shop.example/books#reviews');
});

test('a landing for a session this browser never handed over, as another app\'s hand over brings, connects nothing',
  async () => {
    const { app, env } = setup({ bound: false });
    const forged = `https://shop.example/books#tensorpass-bind=${toBase64url(randomBytes(16))}.`
      + toBase64url(randomBytes(32));
    const landed = anotherTab(env, forged);
    assert.equal(landed.tab.address.href, 'https://shop.example/books');
    assert.equal(await landed.connection.connect(), null);
    assert.equal(app.sockets.length, 0);
  });

test('a first-time hand over on a deep page returns the landing tab to that page and restores the draft once',
  async () => {
    const { app, env, siteStorage, connection } = setup({ bound: false });
    app.handedOver(await connection.handOver(PAGE, 'Where is my order?'));
    const landing = app.landing!;
    const landed = anotherTab(env, landing);
    assert.deepEqual(landed.tab.address.navigated, [PAGE]);
    assert.equal(landed.tab.address.href, PAGE);
    assert.equal(landed.connection.takeDraft(), null);
    assert.deepEqual(
      JSON.parse(landed.tab.storage.getItem('tensorpass.localConnection.draft')!),
      { text: 'Where is my order?', at: 1_000 },
    );
    assert.equal(app.sockets.length, 0);
    assert.equal(siteStorage.getItem('tensorpass.localConnection.handed'), null);

    const destinationPage = Object.assign(new EventTarget(), {
      document: Object.assign(new EventTarget(), { visibilityState: 'visible' }),
    });
    const destination = new LocalConnection({ ...landed.tab, address: playedAddress(PAGE) });
    destination.watch(destinationPage as unknown as Window);
    assert.equal((await destination.connect())?.host, 'local');
    assert.equal(app.bindings.size, 1);
    assert.equal(destination.takeDraft(), 'Where is my order?');
    assert.equal(destination.takeDraft(), null);
    assert.equal(landed.tab.storage.getItem('tensorpass.localConnection.draft'), null);

    const reloadAddress = playedAddress(PAGE);
    const reload = new LocalConnection({ ...landed.tab, address: reloadAddress });
    assert.equal(reload.takeDraft(), null);
    const reloadPage = Object.assign(new EventTarget(), {
      document: Object.assign(new EventTarget(), { visibilityState: 'visible' }),
    });
    reload.watch(reloadPage as unknown as Window);
    assert.deepEqual(reloadAddress.navigated, []);
    assert.equal(reloadAddress.href, PAGE);
  });

test('a hand over from the home page stays on it, keeps the router guard, and delivers the draft once', async () => {
  const { app, env, connection } = setup({ bound: false });
  app.handedOver(await connection.handOver('https://shop.example/', 'Where is my order?'));
  const landing = app.landing!;
  const landed = anotherTab(env, landing);
  assert.deepEqual(landed.tab.address.navigated, []);
  assert.equal(landed.tab.address.href, 'https://shop.example/');
  assert.equal(landed.tab.address.later.length, 1);
  assert.equal((await landed.connection.connect())?.host, 'local');
  assert.equal(landed.connection.takeDraft(), 'Where is my order?');
  assert.equal(landed.connection.takeDraft(), null);
  landed.tab.address.href = landing;
  landed.tab.address.runLater();
  assert.equal(landed.tab.address.href, 'https://shop.example/');
  landed.tab.address.href = 'https://shop.example/#reviews';
  landed.tab.address.runLater();
  assert.equal(landed.tab.address.href, 'https://shop.example/#reviews');
});

test('a hand over from a hash router or an anchor returns the landing tab within the same document and connects '
  + 'there', async () => {
  for (const start of ['https://shop.example/#/orders', 'https://shop.example/#section']) {
    const { app, env, connection } = setup({ bound: false });
    app.handedOver(await connection.handOver(start, 'Where is my order?'));
    const landing = app.landing!;
    const landed = anotherTab(env, landing);
    assert.deepEqual(landed.tab.address.navigated, [], start);
    assert.equal(landed.tab.address.href, start, start);
    assert.equal(landed.tab.address.later.length, 1, start);
    assert.equal((await landed.connection.connect())?.host, 'local', start);
    assert.equal(app.bindings.size, 1, start);
    assert.equal(landed.connection.takeDraft(), 'Where is my order?', start);
    assert.equal(landed.connection.takeDraft(), null, start);
    landed.tab.address.href = landing;
    landed.tab.address.runLater();
    assert.equal(landed.tab.address.href, start, start);
  }
});

test('a tampered return path keeps the landing on the home page and still connects', async () => {
  const tampered: unknown[] = [
    'https://evil.com/books', '//evil.com/books', '/\\evil.com', 'javascript:alert(1)', '/',
    '/books#tensorpass-bind=abc.def', 42, null,
  ];
  for (const returnPath of tampered) {
    const { app, env, siteStorage, connection } = setup({ bound: false });
    app.handedOver(await connection.handOver(PAGE, 'Where is my order?'));
    const handed = JSON.parse(siteStorage.getItem('tensorpass.localConnection.handed')!) as
      Record<string, Record<string, unknown>>;
    const [entry] = Object.values(handed);
    entry.returnPath = returnPath;
    siteStorage.setItem('tensorpass.localConnection.handed', JSON.stringify(handed));
    const landed = anotherTab(env, app.landing!);
    assert.deepEqual(landed.tab.address.navigated, [], String(returnPath));
    assert.equal(landed.tab.address.href, 'https://shop.example/', String(returnPath));
    assert.equal(landed.tab.address.later.length, 1, String(returnPath));
    assert.equal((await landed.connection.connect())?.host, 'local', String(returnPath));
    assert.equal(landed.connection.takeDraft(), 'Where is my order?', String(returnPath));
    assert.equal(landed.connection.takeDraft(), null, String(returnPath));
  }
});

test('the page always proves its binding to an app whose hello declares the origin proof, and the app refuses a '
  + 'binding it does not keep from a page that holds no landing\'s code', async () => {
  for (const bound of [true, false]) {
    const { app, connection, siteStorage } = await handedOver({ bound });
    assert.equal((await connection.connect())?.host, bound ? 'local' : undefined);
    const [ready] = app.readyFrames;
    assert.deepEqual(Object.keys(ready).sort(), ['binding', 'proof', 'ready']);
    assert.equal(ready.binding, JSON.parse(siteStorage.getItem(BINDING_KEY)!).id);
    assert.equal(app.sockets[0].closed, !bound);
    assert.equal(app.bindings.size, bound ? 1 : 0);
  }
});
