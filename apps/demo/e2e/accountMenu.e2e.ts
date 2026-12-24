// The account menu beside a module's close button (#248), with OpenRouter and AI Wallet played. A web account alone
// offers the wallet's install and its sign out. A wallet that answers alone leaves no menu. A web account signed in
// before the wallet keeps answering until the visitor connects the site in the wallet from the menu; then the menu
// switches between the two sources, marks the one that answers, and the pick holds after a reload. The wallet goes on
// with the chat of the account, and a reload after a sign out of the account shows that chat. The menu answers the
// keyboard, Escape closes it alone and gives the focus back to its button, a click outside closes it, and it fits a
// phone's width, in Hebrew too, and in the Web Components.

import { expect, test } from '@playwright/test';
import type { BrowserContext, Locator, Page } from '@playwright/test';
import { CORS } from './playedGateway.ts';

const WALLET_ANSWER = 'From the wallet.';
const WEB_ANSWER = 'From OpenRouter.';

// AI Wallet installed, approving the site once the visitor connects it, or from the start with `approved`. The
// approval holds across the test's reloads, as the wallet keeps it.
async function installedWallet(page: Page, { approved = false } = {}) {
  await page.addInitScript((approvedAtStart) => {
    const link = { connected: true, providerName: 'Claude', model: 'claude-test' };
    const linked = () => approvedAtStart || sessionStorage.getItem('e2e-approved') === '1';
    Object.assign(window, {
      aiwallet: {
        isAIWallet: true,
        host: 'extension',
        onLink: () => () => undefined,
        request: async (method: string, _params: unknown, onEvent?: (event: unknown) => void) => {
          if (method === 'status') {
            return linked() ? link : { connected: false };
          }
          if (method === 'connect') {
            sessionStorage.setItem('e2e-approved', '1');
            return link;
          }
          if (method !== 'chat') {
            return {};
          }
          onEvent?.({ kind: 'start', providerName: 'Claude', model: 'claude-test' });
          onEvent?.({ kind: 'text', delta: 'From the wallet.' });
          return { message: { role: 'assistant', content: 'From the wallet.' }, finishReason: 'stop' };
        },
      },
    });
  }, approved);
}

// An OpenRouter sign in of an earlier visit, put in the site's storage once per tab so a sign out holds across a
// reload, and OpenRouter answering every chat with one line.
async function signedInWithOpenRouter(page: Page, context: BrowserContext) {
  await page.addInitScript(() => {
    if (!sessionStorage.getItem('e2e-seeded')) {
      sessionStorage.setItem('e2e-seeded', '1');
      localStorage.setItem('aiconnect:web-account', JSON.stringify({ account: 'openrouter', key: 'sk-or-v1-played' }));
    }
  });
  await context.route('https://openrouter.ai/api/v1/models/**', (route) => route.fulfill({
    headers: CORS, json: { data: { id: 'openrouter/auto', architecture: { input_modalities: ['text'] } } },
  }));
  const answer = { choices: [{ delta: { content: WEB_ANSWER }, finish_reason: 'stop' }] };
  await context.route('https://openrouter.ai/api/v1/chat/completions', (route) => (
    route.request().method() === 'OPTIONS'
      ? route.fulfill({ status: 204, headers: CORS })
      : route.fulfill({
        status: 200, headers: { ...CORS, 'content-type': 'text/event-stream' },
        body: `data: ${JSON.stringify(answer)}\n\ndata: [DONE]\n\n`,
      })
  ));
}

const menuButton = (scope: Page | Locator) => scope.locator('.aic-head, .aic-search-foot')
  .getByRole('button', { name: 'Account' });

async function openMenu(page: Page): Promise<Locator> {
  await menuButton(page).click();
  const menu = page.getByRole('menu', { name: 'Account' });
  await expect(menu).toBeVisible();
  return menu;
}

async function ask(page: Page, question: string, answer: string) {
  await page.getByRole('textbox', { name: 'Ask a question' }).fill(question);
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.locator('.aic-answer').last()).toHaveText(answer);
}

test('a web account alone offers the wallet\'s install and its sign out, which holds after a reload', async ({
  page, context,
}) => {
  await signedInWithOpenRouter(page, context);
  await page.goto('/?module=inline');
  await expect(page.locator('.aic-account')).toContainText('Answers with OpenRouter');
  await expect(menuButton(page)).toHaveAttribute('aria-haspopup', 'menu');
  await expect(menuButton(page)).toHaveAttribute('aria-expanded', 'false');

  const menu = await openMenu(page);
  await expect(menuButton(page)).toHaveAttribute('aria-expanded', 'true');
  await expect(menu.getByRole('menuitem')).toHaveText(['Install AI Wallet', 'Sign out of OpenRouter']);
  await expect(menu.getByRole('menuitem', { name: 'Install AI Wallet' })).toHaveAttribute('target', '_blank');
  await expect(menu.getByRole('menuitemradio')).toHaveCount(0);

  await menu.getByRole('menuitem', { name: 'Sign out of OpenRouter' }).click();
  await expect(page.locator('.aic-web').getByRole('button')).toHaveText(['Sign in with OpenRouter']);
  await expect(menuButton(page)).toHaveCount(0);
  await page.reload();
  await expect(page.locator('.aic-web').getByRole('button')).toHaveText(['Sign in with OpenRouter']);
  expect(await page.evaluate(() => localStorage.getItem('aiconnect:web-account'))).toBeNull();
});

test('a wallet that answers alone leaves no account menu', async ({ page }) => {
  await installedWallet(page, { approved: true });
  await page.goto('/?module=inline');
  await expect(page.locator('.aic-account')).toContainText('Answers with Claude');
  await ask(page, 'A calm book', WALLET_ANSWER);
  await expect(menuButton(page)).toHaveCount(0);
});

test('a web account keeps answering until the wallet connects, then the menu switches and the pick holds', async ({
  page, context,
}) => {
  await installedWallet(page);
  await signedInWithOpenRouter(page, context);
  await page.goto('/?module=inline');
  await expect(page.locator('.aic-account')).toContainText('Answers with OpenRouter');
  await ask(page, 'A calm book', WEB_ANSWER);

  let menu = await openMenu(page);
  await expect(menu.getByRole('menuitem')).toHaveText(['Connect AI Wallet', 'Sign out of OpenRouter']);
  await menu.getByRole('menuitem', { name: 'Connect AI Wallet' }).click();
  await expect(page.locator('.aic-account')).toContainText('Answers with Claude');
  await ask(page, 'Another one', WALLET_ANSWER);

  menu = await openMenu(page);
  const sources = menu.getByRole('group', { name: 'Answers with' }).getByRole('menuitemradio');
  await expect(sources).toHaveText(['AI Wallet', 'OpenRouter']);
  // AI Wallet shows the TensorPass mark before its name. OpenRouter shows the mark of its sign in button.
  await expect(sources.first().locator('svg.aic-web-mark')).toHaveCount(1);
  await expect(sources.last().locator('span.aic-web-mark')).toHaveCount(1);
  await expect(sources.first()).toHaveAttribute('aria-checked', 'true');
  await expect(sources.last()).toHaveAttribute('aria-checked', 'false');
  await expect(menu.getByRole('menuitem')).toHaveText(['Sign out of OpenRouter']);
  await sources.last().click();
  await expect(menu).toBeHidden();
  await expect(page.locator('.aic-account')).toContainText('Answers with OpenRouter');
  await ask(page, 'And a third', WEB_ANSWER);

  await page.reload();
  await expect(page.locator('.aic-account')).toContainText('Answers with OpenRouter');
  menu = await openMenu(page);
  await expect(menu.getByRole('menuitemradio', { name: 'OpenRouter' }))
    .toHaveAttribute('aria-checked', 'true');
  await menu.getByRole('menuitemradio', { name: 'AI Wallet' }).click();
  await expect(page.locator('.aic-account')).toContainText('Answers with Claude');

  await openMenu(page);
  await page.getByRole('menuitem', { name: 'Sign out of OpenRouter' }).click();
  await expect(page.locator('.aic-account')).toContainText('Answers with Claude');
  await expect(menuButton(page)).toHaveCount(0);
  await expect(page.getByRole('textbox', { name: 'Ask a question' })).toBeFocused();
});

test('the chat the wallet goes on with after a sign out of the web account comes back after a reload', async ({
  page, context,
}) => {
  await installedWallet(page);
  await signedInWithOpenRouter(page, context);
  await page.goto('/?module=inline');
  await expect(page.locator('.aic-account')).toContainText('Answers with OpenRouter');
  await ask(page, 'A calm book', WEB_ANSWER);
  let menu = await openMenu(page);
  await menu.getByRole('menuitem', { name: 'Connect AI Wallet' }).click();
  await expect(page.locator('.aic-account')).toContainText('Answers with Claude');
  menu = await openMenu(page);
  await menu.getByRole('menuitem', { name: 'Sign out of OpenRouter' }).click();
  await expect(menuButton(page)).toHaveCount(0);
  await ask(page, 'Another one', WALLET_ANSWER);
  const questions = page.locator('.aic-question');
  await expect(questions).toHaveText([/A calm book$/, /Another one$/]);

  await page.reload();
  await expect(page.locator('.aic-account')).toContainText('Answers with Claude');
  await expect(questions).toHaveText([/A calm book$/, /Another one$/]);
});

for (const { width, watcher } of [{ width: 1280, watcher: 'no close watcher' }, { width: 390, watcher: 'a phone' }]) {
  test(`the keys move through the menu and Escape closes it alone, in the popup with ${watcher}`, async ({
    page, context,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    await installedWallet(page, { approved: true });
    await signedInWithOpenRouter(page, context);
    await page.goto('/?module=popup');
    await page.locator('.aic-fab').click();
    await expect(page.locator('.aic-popup')).toBeVisible();
    // On a phone the popup covers the screen and holds the browser's close watcher, which Escape reaches first.
    expect(await page.evaluate(() => 'CloseWatcher' in window)).toBe(true);

    const button = menuButton(page);
    await button.focus();
    await page.keyboard.press('Enter');
    const items = page.getByRole('menu', { name: 'Account' }).locator('[role^="menuitem"]');
    await expect(items.first()).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(items.nth(1)).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await expect(items.first()).toBeFocused();
    await page.keyboard.press('End');
    await expect(items.last()).toBeFocused();
    await page.keyboard.press('Home');
    await expect(items.first()).toBeFocused();

    await page.keyboard.press('Escape');
    await expect(page.getByRole('menu')).toHaveCount(0);
    await expect(button).toBeFocused();
    await expect(button).toHaveAttribute('aria-expanded', 'false');
    await expect(page.locator('.aic-popup')).toBeVisible();

    await page.keyboard.press('ArrowUp');
    await expect(items.last()).toBeFocused();
    await page.keyboard.press('ArrowUp');
    await expect(items.nth(1)).toHaveAccessibleName('OpenRouter');
    await page.keyboard.press('Enter');
    await expect(page.locator('.aic-account')).toContainText('Answers with OpenRouter');
    await expect(button).toBeFocused();
    await expect(page.locator('.aic-popup')).toBeVisible();

    await page.keyboard.press('Enter');
    await expect(items.first()).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.getByRole('menu')).toHaveCount(0);
    await expect(page.locator('.aic-popup').getByRole('button', { name: 'Close' })).toBeFocused();

    await openMenu(page);
    await page.locator('.aic-popup .aic-head-title').click();
    await expect(page.getByRole('menu')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(page.locator('.aic-popup')).toBeHidden();
  });
}

test('on a phone the menu fits the screen, from the right edge in English and the left edge in Hebrew', async ({
  page, context,
}) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await installedWallet(page, { approved: true });
  await signedInWithOpenRouter(page, context);
  for (const lang of ['en', 'he']) {
    await page.goto(`/?module=inline&lang=${lang}`);
    await page.locator('.aic-head .aic-account-menu > button').click();
    const menu = page.locator('.aic-menu');
    await expect(menu.locator('[role="menuitemradio"]')).toHaveCount(2);
    const box = (await menu.boundingBox())!;
    const button = (await page.locator('.aic-account-menu > button').boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(360);
    if (lang === 'en') {
      expect(Math.round(box.x + box.width)).toBe(Math.round(button.x + button.width));
    } else {
      expect(Math.round(box.x)).toBe(Math.round(button.x));
    }
  }
  await expect(page.locator('.aic-menu [role="menuitemradio"]').last()).toHaveText('OpenRouter');
  await expect(page.locator('.aic-menu [role="menuitem"]')).toHaveText(['התנתקות מ OpenRouter']);
});

test('the Web Components draw the same menu, which switches the source', async ({ page, context }) => {
  await installedWallet(page, { approved: true });
  await signedInWithOpenRouter(page, context);
  await page.goto('/elements.html');
  const chat = page.locator('aiconnect-chat[variant="inline"]');
  await expect(chat.locator('.aic-account')).toContainText('Answers with Claude');
  await chat.getByRole('button', { name: 'Account' }).click();
  await chat.getByRole('menuitemradio', { name: 'OpenRouter' }).click();
  await expect(chat.locator('.aic-account')).toContainText('Answers with OpenRouter');
  await expect(chat.getByRole('menu')).toHaveCount(0);
  await expect(chat.getByRole('button', { name: 'Account' })).toBeFocused();
});
