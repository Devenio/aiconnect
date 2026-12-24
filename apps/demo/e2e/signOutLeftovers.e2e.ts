// These tests check that a tab keeps nothing of a visitor whose sign in ended that the next visitor of the tab would
// send with their own account. The question box drops the text and the file of a question not sent yet, and the
// search bar drops its last question. A question that waits for a sign in, and a free answer that waits for one after
// its tool ran, go on with no sign in a page Back gives back or React kept hidden did not see start. A visitor who
// leaves a page and comes back with no sign in keeps the question, and a question asked while AI Wallet does not
// connect the site goes out with the sign in the site's own button starts. A tab whose localStorage is full sees a
// sign out in another tab. OpenRouter is played as in signOutElsewhere.e2e.ts: the first sign in gets key-A, the next
// one key-B, and every chat request is recorded with its key and its messages. Playwright turns the back/forward
// cache off, so these tests run in Chromium's own headless mode with the cache on, and with a desktop Chrome's user
// agent, which TensorPass's free answers need (playedGateway.ts).

import { expect, test } from '@playwright/test';
import type { BrowserContext, Locator, Page } from '@playwright/test';
import { asVisitorBrowser, CORS, playFreeAnswers, SITE_KEY } from './playedGateway.ts';

test.use({
  channel: 'chromium',
  userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) '
    + 'Chrome/143.0.0.0 Safari/537.36',
  launchOptions: { ignoreDefaultArgs: ['--disable-back-forward-cache'] },
});

// The first visitor tells the chat this, and no request with the next visitor's key may carry it.
const PRIVATE = 'My file number is 4411';

interface Chat {
  key: string;
  // `messages` holds the request's messages other than the system prompt, as JSON.
  messages: string;
}

// playOpenRouter plays OpenRouter's sign in, key exchange, model catalog and chat. The chat answers with the key that
// called it.
async function playOpenRouter(context: BrowserContext): Promise<Chat[]> {
  const chats: Chat[] = [];
  let signIns = 0;
  await context.route('https://openrouter.ai/auth**', (route) => {
    const back = new URL(new URL(route.request().url()).searchParams.get('callback_url')!);
    back.search = '?code=played';
    return route.fulfill({ contentType: 'text/html',
      body: `<script>location.replace(${JSON.stringify(back)})</script>` });
  });
  await context.route('https://openrouter.ai/api/v1/**', async (route) => {
    const url = route.request().url();
    if (route.request().method() === 'OPTIONS') {
      return route.fulfill({ status: 204, headers: CORS });
    }
    if (url.endsWith('/auth/keys')) {
      signIns += 1;
      return route.fulfill({ headers: CORS, json: { key: `key-${'AB'[signIns - 1]}` } });
    }
    if (!url.endsWith('/chat/completions')) {
      return route.fulfill({ headers: CORS, json: { data: { architecture: { input_modalities: ['text'] } } } });
    }
    const key = (await route.request().allHeaders()).authorization.slice('Bearer '.length);
    const { messages } = route.request().postDataJSON() as { messages: { role: string }[] };
    chats.push({ key, messages: JSON.stringify(messages.filter(({ role }) => role !== 'system')) });
    const answer = { choices: [{ delta: { content: `Answered with ${key}.` }, finish_reason: 'stop' }] };
    return route.fulfill({ headers: { ...CORS, 'content-type': 'text/event-stream' },
      body: `data: ${JSON.stringify(answer)}\n\ndata: [DONE]\n\n` });
  });
  return chats;
}

const inline = (page: Page) => page.locator('.aic-inline');
const field = (chat: Locator) => chat.getByRole('textbox', { name: 'Ask a question' });
const lastAnswer = (chat: Locator) => chat.locator('.aic-answer').last();
// leaked gives the requests that sent something the first visitor told the chat with the next visitor's key.
const leaked = (chats: Chat[]) => chats.filter(({ key, messages }) => key === 'key-B' && messages.includes('4411'));

async function ask(chat: Locator, question: string) {
  await field(chat).fill(question);
  await chat.getByRole('button', { name: 'Send' }).click();
}

// signIn signs in with OpenRouter from the sign in offer of the module `chat`, through the popup window.
async function signIn(page: Page, chat: Locator) {
  const opened = page.waitForEvent('popup');
  await chat.getByRole('button', { name: 'Sign in with OpenRouter' }).first().click();
  const popup = await opened;
  if (!popup.isClosed()) {
    await popup.waitForEvent('close');
  }
  await expect(chat.locator('.aic-account')).toContainText('Answers with OpenRouter');
}

async function signOut(page: Page, chat: Locator) {
  await chat.getByRole('button', { name: 'Account' }).click();
  await page.getByRole('menuitem', { name: 'Sign out of OpenRouter' }).click();
  await expect(chat.locator('.aic-account')).toHaveCount(0);
}

// openPopup opens the popup of /?module=popup and returns it.
async function openPopup(page: Page): Promise<Locator> {
  await page.locator('.aic-fab').click();
  await expect(page.locator('.aic-popup')).toBeVisible();
  return page.locator('.aic-popup');
}

// On the popup page at `address`, the first visitor signs in and out, and the next visitor signs in with key-B.
async function nextVisitorSignsIn(page: Page, address = '/?module=popup') {
  await page.goto(address);
  const popup = await openPopup(page);
  await signIn(page, popup);
  await signOut(page, popup);
  await signIn(page, popup);
}

// goBack goes Back and waits until the browser gives the page back from its back/forward cache.
async function goBack(page: Page) {
  await page.goBack({ waitUntil: 'commit' });
  await expect.poll(() => page.evaluate(() => (window as { givenBack?: boolean }).givenBack)).toBe(true);
}

// noteBack marks each page the back/forward cache gives back, for goBack.
const noteBack = (page: Page) => page.addInitScript(() => {
  addEventListener('pageshow', ({ persisted }) => Object.assign(window, { givenBack: persisted }));
});

test('the text and the file of a question not sent leave the question box with the sign out', async ({
  page, context,
}) => {
  const chats = await playOpenRouter(context);
  await page.goto('/?module=inline&attachments');
  await signIn(page, inline(page));
  await field(inline(page)).fill(PRIVATE);
  await inline(page).locator('.aic-composer input[type="file"]').setInputFiles(
    { name: 'payslip-4411.txt', mimeType: 'text/plain', buffer: Buffer.from('Salary: 61000') });
  await expect(inline(page).locator('.aic-composer')).toContainText('payslip-4411.txt');
  await signOut(page, inline(page));
  await signIn(page, inline(page));
  await expect(field(inline(page))).toHaveValue('');
  await expect(inline(page).locator('.aic-composer')).not.toContainText('payslip-4411.txt');
  await ask(inline(page), 'Hello');
  await expect(lastAnswer(inline(page))).toHaveText('Answered with key-B.');
  expect(leaked(chats)).toEqual([]);
});

test('the search bar drops its question with the sign out', async ({ page, context }) => {
  const chats = await playOpenRouter(context);
  const search = page.locator('.aic-search');
  const bar = search.locator('.aic-search-input');
  await page.goto('/?module=search');
  await bar.fill(PRIVATE);
  await bar.press('Enter');
  await signIn(page, search);
  await expect(lastAnswer(search)).toHaveText('Answered with key-A.');
  await signOut(page, search);
  await expect(bar).toHaveValue('');
  await bar.fill('Hello');
  await bar.press('Enter');
  await signIn(page, search);
  await expect(lastAnswer(search)).toHaveText('Answered with key-B.');
  expect(leaked(chats)).toEqual([]);
});

test('a question that waited for a sign in is dropped once Back gives its page back after the next sign in',
  async ({ page, context }) => {
    const chats = await playOpenRouter(context);
    await noteBack(page);
    await page.goto('/?module=inline');
    await ask(inline(page), PRIVATE);
    await expect(inline(page).locator('.aic-question')).toHaveCount(1);
    await nextVisitorSignsIn(page);
    await goBack(page);
    await expect(inline(page).locator('.aic-account')).toContainText('Answers with OpenRouter');
    await expect(inline(page).locator('.aic-question')).toHaveCount(0);
    await ask(inline(page), 'Hello');
    await expect(lastAnswer(inline(page))).toHaveText('Answered with key-B.');
    expect(chats.map(({ key, messages }) => `${key} ${messages}`)).toEqual(
      ['key-B [{"role":"user","content":"Hello"}]']);
  });

test('a question that waited for a sign in is dropped once React shows its page again after the next sign in',
  async ({ page, context }) => {
    const chats = await playOpenRouter(context);
    const form = page.getByRole('radiogroup', { name: 'Form' });
    await page.goto('/?module=inline&activity');
    await ask(inline(page), PRIVATE);
    await expect(inline(page).locator('.aic-question')).toHaveCount(1);
    await form.getByRole('radio', { name: 'Popup' }).click();
    await expect(inline(page)).toBeHidden();
    const popup = await openPopup(page);
    await signIn(page, popup);
    await signOut(page, popup);
    await signIn(page, popup);
    await form.getByRole('radio', { name: 'Inline' }).click();
    await expect(inline(page)).toBeVisible();
    await expect(inline(page).locator('.aic-question')).toHaveCount(0);
    await ask(inline(page), 'Hello');
    await expect(lastAnswer(inline(page))).toHaveText('Answered with key-B.');
    expect(leaked(chats)).toEqual([]);
  });

test('a question kept while the visitor left and came back with no sign in goes out once they sign in', async ({
  page, context,
}) => {
  const chats = await playOpenRouter(context);
  await noteBack(page);
  await page.goto('/?module=inline');
  await ask(inline(page), PRIVATE);
  await page.goto('/?module=popup');
  await goBack(page);
  await expect(inline(page).locator('.aic-question')).toHaveText(`Your question: ${PRIVATE}`);
  await signIn(page, inline(page));
  await expect(lastAnswer(inline(page))).toHaveText('Answered with key-A.');
  expect(chats.map(({ key }) => key)).toEqual(['key-A']);
  expect(chats[0].messages).toContain('4411');
});

interface SiteWindow extends Window {
  siteClient: { signIn: (account: 'openrouter') => Promise<void> };
}

// declinedWallet installs AI Wallet with the site not connected in it, and the visitor declines to connect the site.
const declinedWallet = (page: Page) => page.addInitScript(() => {
  Object.assign(window, {
    aiwallet: {
      isAIWallet: true,
      host: 'extension',
      onLink: () => () => undefined,
      request: async (method: string) => {
        if (method === 'connect') {
          throw Object.assign(new Error('The visitor declined'), { reason: 'declined' });
        }
        return { connected: false };
      },
    },
  });
});

// The demo's entry module keeps its client in `client`, and the test hands it to the page as `siteClient`.
const exposeClient = (page: Page) => page.route('**/src/main.tsx', async (route) => {
  const response = await route.fetch();
  await route.fulfill({ response, body: `${await response.text()}\nwindow.siteClient = client;\n` });
});

// siteSignIn signs in with OpenRouter from a button of the site's own, which calls the client as a site's code does.
async function siteSignIn(page: Page) {
  await page.evaluate(() => {
    const button = document.createElement('button');
    button.textContent = 'Sign in on the site';
    button.addEventListener('click', () => void (window as unknown as SiteWindow).siteClient.signIn('openrouter'));
    document.body.append(button);
  });
  const opened = page.waitForEvent('popup');
  await page.getByRole('button', { name: 'Sign in on the site' }).click();
  const popup = await opened;
  if (!popup.isClosed()) {
    await popup.waitForEvent('close');
  }
}

test('a question asked while AI Wallet does not connect the site goes out with the sign in the site starts',
  async ({ page, context }) => {
    const chats = await playOpenRouter(context);
    await declinedWallet(page);
    await exposeClient(page);
    await page.goto('/?module=inline');
    await ask(inline(page), PRIVATE);
    await expect(inline(page).locator('.aic-question')).toHaveText(`Your question: ${PRIVATE}`);
    await siteSignIn(page);
    await expect(lastAnswer(inline(page))).toHaveText('Answered with key-A.');
    expect(chats.map(({ key }) => key)).toEqual(['key-A']);
    expect(chats[0].messages).toContain('4411');
  });

test('a free answer that waited for a sign in after its tool ran is dropped once Back gives its page back',
  async ({ page, context }) => {
    const chats = await playOpenRouter(context);
    const search = { id: 's1', name: 'search_books', arguments: { mood: 'calm' } };
    await playFreeAnswers(context, { left: 1, script: () => ({ calls: [search] }) });
    await asVisitorBrowser(page);
    await noteBack(page);
    await page.goto(`/?module=inline&siteKey=${SITE_KEY}`);
    await ask(inline(page), PRIVATE);
    await expect(inline(page).locator('.aic-invite')).toBeVisible();
    await nextVisitorSignsIn(page, `/?module=popup&siteKey=${SITE_KEY}`);
    await goBack(page);
    await expect(inline(page).locator('.aic-account')).toContainText('Answers with OpenRouter');
    // A turn that went on would send its request as the page read the state again; the test gives it a second.
    await page.waitForTimeout(1000);
    expect(chats).toEqual([]);
  });

test('a sign out in another tab ends the sign in of a tab whose localStorage is full', async ({ page, context }) => {
  const chats = await playOpenRouter(context);
  await page.goto('/approvals.html');
  // The test stores the key as 0.1.26 did, with no id of the sign in, then fills the storage so it has no room for one.
  await page.evaluate(() => {
    localStorage.setItem('aiconnect:web-account', JSON.stringify({ account: 'openrouter', key: 'key-A' }));
    for (let size = 1_000_000, count = 0; size >= 1; size = Math.floor(size / 10)) {
      try {
        for (;; count += 1) {
          localStorage.setItem(`site${count}`, 'x'.repeat(size));
        }
      } catch {
        // The storage is full for pieces of this size.
      }
    }
  });
  await page.goto('/?module=inline');
  await ask(inline(page), 'A calm book?');
  await expect(lastAnswer(inline(page))).toHaveText('Answered with key-A.');
  const other = await context.newPage();
  await other.goto('/?module=popup');
  await signOut(other, await openPopup(other));
  await expect(inline(page).locator('.aic-account')).toHaveCount(0);
  await ask(inline(page), 'Still here?');
  await expect(inline(page).locator('.aic-web').getByRole('button', { name: 'Sign in with OpenRouter' }))
    .toBeVisible();
  expect(chats.map(({ key }) => key)).toEqual(['key-A']);
});
