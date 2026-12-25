// Chrome on Android without the wallet, end to end: Use TensorPass hands the tab's session to the TensorPass
// app through an intent address, the app (played in Node, playedTensorPassApp.ts) listens on the loopback and
// opens its landing, the site's home page with a one time code, in another page of the browser as its Custom Tab;
// that page returns to the page the visitor started on, which proves the code and gives the app the site's origin
// binding. Once the tab is visible again the page
// connects, checks the app's hello, proves the binding and asks its question over sealed frames; the answer
// streams into the module, a reload connects again on the same session, and the hand over of another tab of the
// site names the binding and gets no landing. Another app holding the first port, which greets every page, is
// passed over for the app on the next port. The app of protocol 1, the TensorPass app 0.2.2 on Google Play, and the
// app 0.2.4, which speaks protocol 2 with no origin proof, still answer the page until the first release after
// 28 December 2026, for the transition to protocol 2 the owner decided on 14 and 15 December 2026. An app that
// declares the liveness events and then stops answering fails the chat in 10 seconds with the phone's words, and one
// that thinks for 3 minutes with its keepalives keeps its answer, with the page's clock moved on by Playwright.
// After Block on Chrome's prompt to access apps on the device, played through the Permissions API, the step tells
// the visitor how to allow the site and offers Use TensorPass again once they do.
// Chrome on Android is emulated in Chromium from Playwright's device list.

import { devices, expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { handOverOf, PlayedSquatter, PlayedTensorPassApp } from './playedTensorPassApp.ts';
import type { PlayedOptions, PlayedRequest, RequestPlay } from './playedTensorPassApp.ts';

const PIXEL = devices['Pixel 7'];
const ORIGIN = 'http://localhost:4615';
const PAGE = `${ORIGIN}/?module=inline`;
const FIRST_PORT = 47760;
const LINK = { connected: true, providerName: 'Claude', model: 'claude-sonnet-4-5' };

test.use({
  userAgent: PIXEL.userAgent,
  viewport: PIXEL.viewport,
  deviceScaleFactor: PIXEL.deviceScaleFactor,
  isMobile: PIXEL.isMobile,
  hasTouch: PIXEL.hasTouch,
});

// The address the page opens: Chromium on a computer has no app for an intent address and stays on the page,
// so the test reads the navigation the page asked for from the DevTools protocol.
async function handOverAddress(page: Page, click: () => Promise<void>): Promise<string> {
  const devtools = await page.context().newCDPSession(page);
  await devtools.send('Page.enable');
  const requested = new Promise<string>((resolve) => {
    devtools.on('Page.frameRequestedNavigation', ({ url }) => {
      if (url.startsWith('intent:')) {
        resolve(url);
      }
    });
  });
  await click();
  return requested;
}

// The app answers a link to the site, and a chat that streams who answers and its text, holding its second
// half until the test has seen the first.
function playOf(halfway: Promise<void>) {
  return async function* play(request: PlayedRequest): AsyncGenerator<object> {
    if (request.method !== 'chat') {
      yield { kind: 'result', result: LINK };
      return;
    }
    yield { kind: 'start', providerName: LINK.providerName, model: LINK.model };
    yield { kind: 'text', delta: 'Try ' };
    await halfway;
    yield { kind: 'text', delta: 'Piranesi.' };
    yield {
      kind: 'result',
      result: { message: { role: 'assistant', content: 'Try Piranesi.' }, finishReason: 'stop', model: LINK.model },
    };
  };
}

test('the connect window offers Use TensorPass as a button, with no link', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Connect your AI' }).click();
  const dialog = page.getByRole('dialog', { name: 'Connect your AI' });
  await expect(dialog.getByText('Use your AI on this phone')).toBeVisible();
  await expect(dialog.getByText('This site answers through the TensorPass app on this phone, with your AI accounts.'))
    .toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Use TensorPass' })).toBeVisible();
  await expect(dialog.getByRole('link')).toHaveCount(0);
});

// Chrome's answer to its prompt, as `navigator.permissions.query({ name: 'loopback-network' })` gives it; the
// test changes it with `window.playedLoopback.change(state)`, as the visitor does in the site's settings.
async function playLoopbackAccess(page: Page, state: string): Promise<void> {
  await page.addInitScript((initial) => {
    const status = Object.assign(new EventTarget(), { state: initial });
    const change = (next: string) => {
      status.state = next;
      status.dispatchEvent(new Event('change'));
    };
    Object.assign(window, { playedLoopback: { change } });
    const query = navigator.permissions.query.bind(navigator.permissions);
    navigator.permissions.query = (descriptor) => (descriptor.name as string) === 'loopback-network'
      ? Promise.resolve(status as unknown as PermissionStatus) : query(descriptor);
  }, state);
}

test('after Block the module tells how to allow the site, and offers Use TensorPass once it is allowed',
  async ({ page }) => {
    await playLoopbackAccess(page, 'denied');
    await page.goto(PAGE);
    await expect(page.getByText('Allow this site to reach the TensorPass app')).toBeVisible();
    await expect(page.getByText('Site controls, then Permissions, and allow Apps on device', { exact: false }))
      .toBeVisible();
    await expect(page.getByRole('button', { name: 'Use TensorPass' })).toHaveCount(0);
    await page.evaluate(() => (window as unknown as { playedLoopback: { change: (state: string) => void } })
      .playedLoopback.change('granted'));
    await expect(page.getByRole('button', { name: 'Use TensorPass' })).toBeVisible();
    await expect(page.getByText('Allow this site to reach the TensorPass app')).toHaveCount(0);
  });

test('before Chrome asked, the connect window says to tap Allow under Use TensorPass', async ({ page }) => {
  await playLoopbackAccess(page, 'prompt');
  await page.goto('/');
  await page.getByRole('button', { name: 'Connect your AI' }).click();
  const dialog = page.getByRole('dialog', { name: 'Connect your AI' });
  await expect(dialog.getByRole('button', { name: 'Use TensorPass' })).toBeVisible();
  await expect(dialog.getByText('When the browser asks to let this site access other apps and services on this '
    + 'device, tap Allow.')).toBeVisible();
});

// The app answers a link to the site, and answers a chat only once the test lets it, in one piece.
function thinkerOf(thought: Promise<void>): RequestPlay {
  return async function* play(request: PlayedRequest): AsyncGenerator<object> {
    if (request.method !== 'chat') {
      yield { kind: 'result', result: LINK };
      return;
    }
    await thought;
    yield { kind: 'start', providerName: LINK.providerName, model: LINK.model };
    yield { kind: 'text', delta: 'Try Piranesi.' };
    yield {
      kind: 'result',
      result: { message: { role: 'assistant', content: 'Try Piranesi.' }, finishReason: 'stop', model: LINK.model },
    };
  };
}

// The app of the hand over Use TensorPass makes on the page, with `options`, and the function that lets the chat
// go on: its second half, or with `thinks` its whole answer.
async function handOverToPlayedApp(page: Page, options: PlayedOptions, thinks = false) {
  await page.goto(PAGE);
  const address = await handOverAddress(page, () => page.getByRole('button', { name: 'Use TensorPass' }).click());
  const handOver = handOverOf(address);
  expect(handOver.url).toBe(PAGE);
  expect(Buffer.from(handOver.session, 'base64url')).toHaveLength(16);
  expect(Buffer.from(handOver.key, 'base64url')).toHaveLength(65);
  let release = () => undefined as void;
  const halfway = new Promise<void>((resolve) => {
    release = resolve;
  });
  const app = new PlayedTensorPassApp(handOver, thinks ? thinkerOf(halfway) : playOf(halfway), options);
  return { handOver, app, release: () => release() };
}

// The page's clock runs on while the test reads it, so it stops one second ahead of the time read, and only
// runFor moves the page's time on from there.
const PAUSE_AHEAD_MS = 1_000;

async function pauseClock(page: Page): Promise<void> {
  await page.clock.pauseAt(await page.evaluate(() => Date.now()) + PAUSE_AHEAD_MS);
}

// The tab becomes visible again and the visitor asks; the request reaches the app. `connected` runs once the app
// received the page's status request.
async function ask(page: Page, app: PlayedTensorPassApp, connected = (): void => undefined): Promise<PlayedRequest> {
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await app.request('status');
  connected();
  await page.getByRole('textbox', { name: 'Ask a question' }).fill('A book about the sea');
  await page.getByRole('button', { name: 'Send' }).click();
  return app.request('chat');
}

// The tab becomes visible again, the visitor asks, and the app's answer streams into the module.
async function askOverTheConnection(page: Page, release: () => void): Promise<void> {
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await page.getByRole('textbox', { name: 'Ask a question' }).fill('A book about the sea');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.locator('.aic-answer')).toContainText('Try');
  release();
  await expect(page.locator('.aic-answer')).toHaveText('Try Piranesi.');
  // Chrome is not the app's own browser: the wallet says host 'local' and the module keeps its credit.
  await expect(page.locator('.aic-module-foot').getByRole('link', { name: 'AI features powered by TensorPass' }))
    .toBeVisible();
}

// The app's landing in another page of the browser, as its Custom Tab over the app: the site's home page takes the
// session with the code and returns to the page the visitor started on, which proves it and gives the app the
// site's binding, then the app closes that socket and the Custom Tab. The requests the test reads after it are the
// tab's.
async function land(page: Page, app: PlayedTensorPassApp): Promise<void> {
  const landed = await page.context().newPage();
  await landed.goto(app.landing ?? '');
  await expect.poll(() => app.bindings.size).toBe(1);
  await expect(landed).toHaveURL(PAGE);
  app.endSocket();
  await landed.close();
  app.received.splice(0);
}

test('Use TensorPass hands over to the app, and the answer streams over the local connection', async ({ page }) => {
  const { handOver, app, release } = await handOverToPlayedApp(page, { protocol: 2 });
  expect(Buffer.from(handOver.binding ?? '', 'base64url')).toHaveLength(16);
  expect(app.landing).toMatch(new RegExp(`^${ORIGIN}/#tensorpass-bind=${handOver.session}\\.`));
  const squatter = new PlayedSquatter();
  await squatter.listen(FIRST_PORT);
  await app.listen(FIRST_PORT + 1);
  try {
    await land(page, app);
    await askOverTheConnection(page, release);
    // The landing and the tab each passed the squatter over for the app.
    expect(app.origins).toEqual([ORIGIN, ORIGIN]);
    expect(squatter.reached).toHaveLength(2);
    for (const reached of squatter.reached) {
      const squatted = new URL(reached, 'ws://127.0.0.1');
      expect(squatted.searchParams.get('session')).toBe(handOver.session);
      expect(Buffer.from(squatted.searchParams.get('challenge') ?? '', 'base64url')).toHaveLength(16);
    }
    const methods = app.received.map((message) => (message as { request?: PlayedRequest }).request?.method);
    expect(methods).toEqual(expect.arrayContaining(['status', 'chat']));

    await page.reload();
    await expect(page.getByRole('textbox', { name: 'Ask a question' })).toBeVisible();
    // The page shows its text box from the kept session before its new socket reaches the app.
    await expect.poll(() => app.origins).toEqual([ORIGIN, ORIGIN, ORIGIN]);

    const other = await page.context().newPage();
    await other.goto(PAGE);
    const again = handOverOf(await handOverAddress(other,
      () => other.getByRole('button', { name: 'Use TensorPass' }).click()));
    expect(again.binding).toBe([...app.bindings.keys()][0]);
    expect(new PlayedTensorPassApp(again, playOf(Promise.resolve()), { bindings: app.bindings }).landing).toBeNull();
  } finally {
    await Promise.all([app.close(), squatter.close()]);
  }
});

test('the app of protocol 1 still answers the page during the transition to protocol 2', async ({ page }) => {
  const { app, release } = await handOverToPlayedApp(page, { protocol: 1 });
  await app.listen(FIRST_PORT);
  try {
    await askOverTheConnection(page, release);
    const methods = app.received.map((message) => (message as { request?: PlayedRequest }).request?.method);
    expect(methods).toEqual(expect.arrayContaining(['status', 'chat']));
    expect(app.received).not.toContainEqual({ ready: true });
  } finally {
    await app.close();
  }
});

test('the app 0.2.4, which knows no origin proof, still answers the page during the transition', async ({ page }) => {
  const { app, release } = await handOverToPlayedApp(page, { originProof: false, liveness: true });
  expect(app.landing).toBeNull();
  await app.listen(FIRST_PORT);
  try {
    await askOverTheConnection(page, release);
    expect(app.received[0]).toEqual({ ready: true });
    const methods = app.received.map((message) => (message as { request?: PlayedRequest }).request?.method);
    expect(methods).toEqual(expect.arrayContaining(['status', 'chat']));
  } finally {
    await app.close();
  }
});

test('an app that declares liveness and stops answering fails the chat in 10 seconds with the phone\'s words',
  async ({ page }) => {
    await page.clock.install();
    const { app } = await handOverToPlayedApp(page, { liveness: true });
    await app.listen(FIRST_PORT);
    try {
      await land(page, app);
      // The page connects and the app answers its status, then the system stops the app with its socket open.
      const chat = await ask(page, app, () => app.freeze());
      await pauseClock(page);
      await page.clock.runFor(8_000 - PAUSE_AHEAD_MS);
      await expect(page.getByRole('alert')).toHaveCount(0);
      await page.clock.runFor(2_000);
      await expect(page.getByText('TensorPass stopped answering on this phone. Open TensorPass, then try again.'))
        .toBeVisible();
      await app.closed();
      expect(app.received).toContainEqual({ cancel: chat.id });
    } finally {
      await app.close();
    }
  });

test('an app that thinks for 3 minutes with a keepalive every 15 seconds keeps its answer', async ({ page }) => {
  await page.clock.install();
  const { app, release } = await handOverToPlayedApp(page, { liveness: true }, true);
  await app.listen(FIRST_PORT);
  try {
    await land(page, app);
    await ask(page, app);
    await pauseClock(page);
    for (let second = 15; second <= 180; second += 15) {
      await page.clock.runFor(15_000);
      app.keepAlive();
    }
    await expect(page.getByText('TensorPass stopped answering', { exact: false })).toHaveCount(0);
    release();
    await expect(page.locator('.aic-answer')).toHaveText('Try Piranesi.');
  } finally {
    await app.close();
  }
});
