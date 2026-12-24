// A sign out of a web account forgets every conversation the tab kept for that sign in, whatever page the visitor
// signs out on, and a chat that missed the sign out starts again, so the next visitor of the tab who signs in to the
// same account kind neither sees the last visitor's conversation nor sends it with their own key. OpenRouter is played
// as in webAccounts.e2e.ts, its popup sign in sending the window back with a code, and each key exchange gives the
// next key: sk-or-v1-A for the first sign in, sk-or-v1-B for the second. Every chat request is recorded with its
// authorization header and its messages. Playwright turns the back/forward cache off, and its headless shell has no
// tabs, so these tests run in Chromium's own headless mode with the cache on, which the last one goes Back through.

import { expect, test } from '@playwright/test';
import type { BrowserContext, Locator, Page } from '@playwright/test';
import { CORS } from './playedGateway.ts';

test.use({ channel: 'chromium', launchOptions: { ignoreDefaultArgs: ['--disable-back-forward-cache'] } });

const KEYS = ['sk-or-v1-A', 'sk-or-v1-B'];
// What the first visitor tells the chat, which no request with the next visitor's key may carry.
const PRIVATE = 'My file number is 4411';
const NEXT_QUESTION = 'What can you tell me?';

interface Chat {
  authorization: string;
  messages: { role: string; content: unknown }[];
}

function signInPage(back: string): string {
  return `<!doctype html><title>Sign in</title><script>location.replace(${JSON.stringify(back)});</script>`;
}

// OpenRouter's sign in, key exchange, model catalog and chat, which answers with the key that called it.
async function playOpenRouter(context: BrowserContext): Promise<Chat[]> {
  const chats: Chat[] = [];
  let exchanged = 0;
  await context.route('https://openrouter.ai/auth**', async (route) => {
    const url = new URL(route.request().url());
    const back = new URL(url.searchParams.get('callback_url')!);
    back.search = `?code=c${exchanged + 1}`;
    await route.fulfill({ contentType: 'text/html', body: signInPage(back.toString()) });
  });
  await context.route('https://openrouter.ai/api/v1/auth/keys', (route) => {
    if (route.request().method() === 'OPTIONS') {
      return route.fulfill({ status: 204, headers: CORS });
    }
    const key = KEYS[exchanged] ?? 'sk-or-v1-extra';
    exchanged += 1;
    return route.fulfill({ headers: CORS, json: { key } });
  });
  await context.route('https://openrouter.ai/api/v1/models/**', (route) => route.fulfill({
    headers: CORS, json: { data: { id: 'openrouter/auto', architecture: { input_modalities: ['text'] } } },
  }));
  await context.route('https://openrouter.ai/api/v1/chat/completions', (route) => {
    if (route.request().method() === 'OPTIONS') {
      return route.fulfill({ status: 204, headers: CORS });
    }
    const authorization = route.request().headers().authorization ?? '(none)';
    const body = route.request().postDataJSON() as { messages: Chat['messages'] };
    chats.push({ authorization, messages: body.messages });
    const text = `Answered with ${authorization.replace(/^Bearer /, '')}.`;
    const event = { choices: [{ delta: { content: text }, finish_reason: 'stop' }] };
    return route.fulfill({ status: 200, headers: { ...CORS, 'content-type': 'text/event-stream' },
      body: `data: ${JSON.stringify(event)}\n\ndata: [DONE]\n\n` });
  });
  return chats;
}

// Signs in with OpenRouter from the sign in offer of the module `scope`, through the popup window.
async function signIn(page: Page, scope: Locator) {
  const opened = page.waitForEvent('popup');
  await scope.locator('.aic-web').getByRole('button', { name: 'Sign in with OpenRouter' }).click();
  const popup = await opened;
  if (!popup.isClosed()) {
    await popup.waitForEvent('close');
  }
  await expect(scope.locator('.aic-account')).toContainText('Answers with OpenRouter');
}

async function ask(scope: Locator, question: string, answer: string) {
  await scope.getByRole('textbox', { name: 'Ask a question' }).fill(question);
  await scope.getByRole('button', { name: 'Send' }).click();
  await expect(scope.locator('.aic-answer').last()).toHaveText(answer);
}

async function signOut(page: Page, scope: Locator) {
  await scope.locator('.aic-head').getByRole('button', { name: 'Account' }).click();
  await page.getByRole('menu', { name: 'Account' }).getByRole('menuitem', { name: 'Sign out of OpenRouter' }).click();
  await expect(scope.locator('.aic-web').getByRole('button', { name: 'Sign in with OpenRouter' })).toBeVisible();
}

// The popup of /?module=popup, opened.
async function openPopup(page: Page): Promise<Locator> {
  const popup = page.locator('.aic-popup');
  await page.locator('.aic-fab').click();
  await expect(popup).toBeVisible();
  return popup;
}

// The conversations the tab keeps that hold what the first visitor told the chat.
function privateKept(page: Page): Promise<string[]> {
  return page.evaluate((text) => Object.keys(sessionStorage)
    .filter((key) => key.startsWith('aiconnect:chat:') && sessionStorage.getItem(key)!.includes(text)), PRIVATE);
}

// The first visitor signs in on /?module=inline and tells the chat their file number.
async function firstVisitor(page: Page) {
  const inline = page.locator('.aic-inline');
  await page.goto('/?module=inline');
  await signIn(page, inline);
  await ask(inline, PRIVATE, 'Answered with sk-or-v1-A.');
}

// The next visitor, signed in with key B, finds the inline chat empty, and their question goes out alone.
async function nextVisitorAsks(page: Page, inline: Locator, chats: Chat[]) {
  await expect(inline.locator('.aic-account')).toContainText('Answers with OpenRouter');
  await expect(inline.locator('.aic-question')).toHaveCount(0);
  await ask(inline, NEXT_QUESTION, 'Answered with sk-or-v1-B.');
  const sent = chats.at(-1)!;
  expect(sent.authorization).toBe('Bearer sk-or-v1-B');
  expect(sent.messages.filter((message) => message.role !== 'system')).toEqual([
    { role: 'user', content: NEXT_QUESTION },
  ]);
  expect(chats.filter((chat) => JSON.stringify(chat.messages).includes('4411'))
    .map((chat) => chat.authorization)).toEqual(['Bearer sk-or-v1-A']);
}

test('a sign out on the popup page forgets the inline chat, which the next OpenRouter account starts empty', async ({
  page, context,
}) => {
  const chats = await playOpenRouter(context);
  await firstVisitor(page);
  await page.goto('/?module=popup');
  const popup = await openPopup(page);
  await signOut(page, popup);
  expect(await privateKept(page)).toEqual([]);
  await signIn(page, popup);
  await page.goto('/?module=inline');
  await nextVisitorAsks(page, page.locator('.aic-inline'), chats);
});

test('a sign out in another tab forgets the chat this tab kept, which the next OpenRouter account starts empty',
  async ({ page, context }) => {
    const chats = await playOpenRouter(context);
    await firstVisitor(page);
    await page.goto('/?module=popup');
    const other = await context.newPage();
    await other.goto('/?module=inline');
    const otherInline = other.locator('.aic-inline');
    await expect(otherInline.locator('.aic-account')).toContainText('Answers with OpenRouter');
    await signOut(other, otherInline);
    await expect.poll(() => privateKept(page)).toEqual([]);
    await signIn(other, otherInline);
    await other.close();
    await page.goto('/?module=inline');
    await nextVisitorAsks(page, page.locator('.aic-inline'), chats);
  });

test('an inline chat React kept hidden while the visitor signed out and the next one signed in starts again',
  async ({ page, context }) => {
    const chats = await playOpenRouter(context);
    const form = page.getByRole('radiogroup', { name: 'Form' });
    const inline = page.locator('.aic-inline');
    await page.goto('/?module=inline&activity');
    await signIn(page, inline);
    await ask(inline, PRIVATE, 'Answered with sk-or-v1-A.');
    await form.getByRole('radio', { name: 'Popup' }).click();
    await expect(inline).toBeHidden();
    const popup = await openPopup(page);
    await signOut(page, popup);
    await signIn(page, popup);
    await form.getByRole('radio', { name: 'Inline' }).click();
    await expect(inline).toBeVisible();
    await nextVisitorAsks(page, inline, chats);
  });

test('the inline page Back gives after a sign out and another sign in starts again', async ({ page, context }) => {
  const chats = await playOpenRouter(context);
  await page.addInitScript(() => {
    window.addEventListener('pageshow', ({ persisted }) => Object.assign(window, { givenBack: persisted }));
  });
  await firstVisitor(page);
  await page.goto('/?module=popup');
  const popup = await openPopup(page);
  await signOut(page, popup);
  await signIn(page, popup);
  await page.goBack({ waitUntil: 'commit' });
  await expect.poll(() => page.evaluate(() => (window as { givenBack?: boolean }).givenBack)).toBe(true);
  await nextVisitorAsks(page, page.locator('.aic-inline'), chats);
});
