// The mouse wheel over a chat. Over the inline chat of the plain HTML page, it moves the page while the pointer is on
// an empty conversation or on a question box of one line, which have nothing to scroll. Once they scroll, reaching
// their end leaves the page where it is. The popup and the side panel float over the page, so on a wide screen the
// wheel over their conversation and their question box leaves the page where it is even with nothing to scroll. A
// played wallet gives the long answer.

import { expect, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';

const LONG_TEXT = Array.from({ length: 60 }, (_, line) => `Line ${line + 1}`).join('\n\n');

async function playWallet(page: Page) {
  await page.addInitScript((text: string) => {
    Object.assign(window, {
      aiwallet: {
        isAIWallet: true,
        host: 'extension',
        onLink: () => () => undefined,
        request: async (method: string, _params: unknown, onEvent?: (event: unknown) => void) => {
          if (method === 'status') {
            return { connected: true, providerName: 'Claude', model: 'claude-test' };
          }
          if (method !== 'chat') {
            return {};
          }
          onEvent?.({ kind: 'start', providerName: 'Claude', model: 'claude-test' });
          onEvent?.({ kind: 'text', delta: text });
          return { message: { role: 'assistant', content: text }, finishReason: 'stop', model: 'claude-test' };
        },
      },
    });
  }, LONG_TEXT);
}

async function openChat(page: Page) {
  await page.goto('/elements.html');
  const chat = page.locator('aiconnect-chat[variant="inline"]');
  await expect(chat.getByRole('textbox', { name: 'Ask a question' })).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  return { chat, log: chat.locator('.aic-log'), field: chat.locator('.aic-field-input') };
}

const scrollY = (page: Page) => page.evaluate(() => Math.round(window.scrollY));

const scrolls = (box: Locator) => box.evaluate((element) => element.scrollHeight > element.clientHeight);

// Turns the wheel up over the box, the page at its bottom, and returns where the page was.
async function wheelUpFromBottom(page: Page, box: Locator) {
  await page.evaluate(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' }));
  await box.hover();
  const bottom = await scrollY(page);
  expect(bottom).toBeGreaterThan(0);
  await page.mouse.wheel(0, -300);
  return bottom;
}

async function expectPageMoves(page: Page, box: Locator) {
  const bottom = await wheelUpFromBottom(page, box);
  await expect.poll(() => scrollY(page), { message: 'the wheel moves the page up' }).toBeLessThan(bottom);
}

// The box at its own start, so the wheel up has only the page left to move. A page that moves does so within the half
// second.
async function expectPageStays(page: Page, box: Locator) {
  await box.evaluate((element) => {
    element.scrollTop = 0;
  });
  const bottom = await wheelUpFromBottom(page, box);
  await page.waitForTimeout(500);
  expect(await scrollY(page)).toBe(bottom);
}

test('the wheel over the empty conversation moves the page', async ({ page }) => {
  const { log } = await openChat(page);
  expect(await scrolls(log)).toBe(false);
  await expectPageMoves(page, log);
});

test('the wheel over a question box of one line moves the page', async ({ page }) => {
  const { field } = await openChat(page);
  await expectPageMoves(page, field);
});

test('the wheel at the end of a long conversation leaves the page, until New chat empties it', async ({ page }) => {
  await playWallet(page);
  const { chat, log, field } = await openChat(page);
  await field.fill('Count to sixty');
  await field.press('Enter');
  await expect(chat.locator('.aic-answer')).toContainText('Line 60');
  expect(await scrolls(log)).toBe(true);
  await expectPageStays(page, log);
  await expect(log).toHaveCSS('overscroll-behavior-y', 'contain');

  await chat.getByRole('button', { name: 'New chat' }).click();
  await expect(chat.locator('.aic-turn')).toHaveCount(0);
  await expectPageMoves(page, log);
});

test('the wheel at the end of a long question leaves the page, until the question is sent', async ({ page }) => {
  await playWallet(page);
  const { field } = await openChat(page);
  await field.fill(LONG_TEXT);
  expect(await scrolls(field)).toBe(true);
  await expectPageStays(page, field);
  await expect(field).toHaveCSS('overscroll-behavior-y', 'contain');

  await field.press('Enter');
  await expect(field).toHaveValue('');
  await expectPageMoves(page, field);
});

for (const { form, opener } of [{ form: 'popup', opener: '.aic-fab' }, { form: 'panel', opener: '.aic-launcher' }]) {
  test(`the wheel over an empty ${form} leaves the page behind it`, async ({ page }) => {
    // The bookshop fits a taller window without scrolling. Connected, the conversation shows no connection step, which
    // would overflow it.
    await page.setViewportSize({ width: 1280, height: 600 });
    await playWallet(page);
    await page.goto(`/?module=${form}`);
    await page.evaluate(() => document.fonts.ready);
    await page.locator(opener).click();
    const log = page.locator(`.aic-${form} .aic-log`);
    await expect(log.locator('.aic-suggestion').first()).toBeVisible();
    expect(await scrolls(log)).toBe(false);
    await expectPageStays(page, log);
    await expectPageStays(page, page.locator(`.aic-${form} .aic-field-input`));
  });
}
