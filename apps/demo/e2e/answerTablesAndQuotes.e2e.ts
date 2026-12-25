// Tables and quotations in a live browser: a wide table scrolls sideways inside a 360px phone module without
// overflowing the page, chunk-by-chunk streaming holds back partial delimiters and places the caret in the active
// cell, Hebrew RTL and dark mode keep table and quote direction right, and the Web Components render both inside
// their Shadow DOM.

import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';

interface StreamWindow extends Window {
  __pushChunk?: (delta: string) => void;
  __finishStream?: () => void;
}

// A connected wallet whose chat answers with one full text or waits for chunks pushed from the test.
async function stubWallet(page: Page, answer?: string) {
  await page.addInitScript((fixedAnswer: string | undefined) => {
    const win = window as StreamWindow;
    const wallet = {
      isAIWallet: true,
      host: 'extension',
      onLink: () => () => undefined,
      request: async (method: string, _params: unknown, onEvent?: (event: unknown) => void) => {
        if (method === 'status') {
          return { connected: true, providerName: 'Test AI', model: 'test-model' };
        }
        if (method !== 'chat') {
          return {};
        }
        onEvent?.({ kind: 'start', providerName: 'Test AI', model: 'test-model' });
        if (fixedAnswer !== undefined) {
          onEvent?.({ kind: 'text', delta: fixedAnswer });
          return { message: { role: 'assistant', content: fixedAnswer }, finishReason: 'stop', model: 'test-model' };
        }
        let text = '';
        await new Promise<void>((resolve) => {
          win.__pushChunk = (delta: string) => {
            text += delta;
            onEvent?.({ kind: 'text', delta });
          };
          win.__finishStream = () => resolve();
        });
        return { message: { role: 'assistant', content: text }, finishReason: 'stop', model: 'test-model' };
      },
    };
    Object.assign(window, { aiwallet: wallet });
  }, answer);
}

async function ask(page: Page, question: string, label = 'Ask a question') {
  await page.getByRole('textbox', { name: label }).fill(question);
  await page.getByRole('button', { name: label === 'Ask a question' ? 'Send' : 'שליחה' }).click();
}

// Each test asks one question, and its answer has to end as a visitor's does: the chat stops answering and shows
// no failure. A wallet whose answer the SDK cannot read leaves the text it streamed on the page under "Something
// went wrong", so the drawing would be checked on a failed answer.
test.afterEach(async ({ page }) => {
  await expect(page.locator('.aic-stop')).toHaveCount(0);
  await expect(page.locator('.aic-error')).toHaveCount(0);
});

test('on a 360px phone a wide table scrolls in its frame and a quotation renders with its bar', async ({ page }) => {
  const answer = [
    'Compare plans:',
    '',
    '| Tier | Monthly Price | Included Intelligence Levels | Fair Usage Policy | Support Channel |',
    '| :--- | ---: | :---: | :--- | :--- |',
    '| Starter | $5.00 | `quick` | Standard monthly allocation | Community forum |',
    '| Pro | $20.00 | `quick | smart` | Extended monthly allocation | Priority email |',
    '',
    '> Returns are free within **30 days** of purchase.',
  ].join('\n');
  await page.setViewportSize({ width: 360, height: 760 });
  await stubWallet(page, answer);
  await page.goto('/?module=inline');
  await ask(page, 'Compare plans');

  const frame = page.locator('.aic-answer .aic-table');
  await expect(frame).toHaveAttribute('tabindex', '0');
  await expect(frame.locator('thead th')).toHaveCount(5);
  await expect(frame.locator('tbody tr')).toHaveCount(2);
  await expect(frame.locator('tbody tr').nth(1).locator('code')).toHaveText('quick | smart');
  await expect(frame.locator('thead th').nth(1)).toHaveAttribute('data-align', 'right');
  await expect(frame.locator('thead th').nth(2)).toHaveAttribute('data-align', 'center');

  const layout = await frame.evaluate((box) => ({
    scrolls: box.scrollWidth > box.clientWidth,
    pageWidth: document.documentElement.scrollWidth,
  }));
  expect(layout.scrolls).toBe(true);
  expect(layout.pageWidth).toBeLessThanOrEqual(360);

  const quote = page.locator('.aic-answer blockquote');
  await expect(quote).toContainText('Returns are free within 30 days of purchase.');
  const borderWidth = await quote.evaluate((el) => parseFloat(getComputedStyle(el).borderInlineStartWidth));
  expect(borderWidth).toBeGreaterThanOrEqual(3);
});

test('chunk-by-chunk streaming suppresses partial syntax and places the caret in the active cell', async ({ page }) => {
  await stubWallet(page);
  await page.goto('/?module=inline');
  await ask(page, 'Stream a table and quote');

  const push = (delta: string) => page.evaluate((chunk) => (window as StreamWindow).__pushChunk?.(chunk), delta);
  const answer = page.locator('.aic-answer');

  await push('Plans');
  await expect(answer).toHaveText('Plans');
  // A header row waits for its delimiter row, so its pipes never show.
  await push(':\n| Plan | Price |');
  await expect(answer).toHaveText('Plans:');
  await push('\n| ---');
  await expect(answer).toHaveText('Plans:');
  await expect(answer.locator('table')).toHaveCount(0);

  await push(' | --- |\n|');
  await expect(answer.locator('table thead th')).toHaveCount(2);
  await expect(answer.locator('table tbody')).toHaveCount(0);
  await expect(answer.locator('table thead th').nth(1).locator('.aic-caret')).toHaveCount(1);

  // The caret sits in the cell being written, the first one while `| Du` arrives.
  await push(' Du');
  const cells = answer.locator('table tbody td');
  await expect(cells.nth(0)).toHaveText('Du');
  await expect(cells.nth(0).locator('.aic-caret')).toHaveCount(1);
  await expect(cells.nth(1).locator('.aic-caret')).toHaveCount(0);
  await push('o | $2');
  await expect(cells.nth(1)).toHaveText('$2');
  await expect(cells.nth(1).locator('.aic-caret')).toHaveCount(1);
  await expect(answer.locator('.aic-caret')).toHaveCount(1);

  await push('0 |\n\n>');
  await expect(answer.locator('table tbody tr')).toHaveCount(1);
  await expect(answer.locator('blockquote')).toHaveCount(0);
  await expect(answer).not.toContainText('>');

  await push(' Quoted policy');
  await expect(answer.locator('blockquote')).toContainText('Quoted policy');
  await expect(answer.locator('blockquote .aic-caret')).toHaveCount(1);

  await page.evaluate(() => (window as StreamWindow).__finishStream?.());
  await expect(answer.locator('.aic-caret')).toHaveCount(0);
});

test('Hebrew RTL and dark mode render table and quotation right to left with Latin cells', async ({ page }) => {
  const answer = [
    '| ספר | מחיר |',
    '|---|---|',
    '| Piranesi | 42 |',
    '',
    '> - החזרה חינם',
    '> - תוך 30 יום',
  ].join('\n');
  await stubWallet(page, answer);
  await page.goto('/?module=inline&lang=he&theme=dark');
  await ask(page, 'השווה ספרים', 'כתבו שאלה');

  const table = page.locator('.aic-answer table');
  const quote = page.locator('.aic-answer blockquote');
  await expect(table).toHaveAttribute('dir', 'rtl');
  await expect(quote).toHaveAttribute('dir', 'rtl');
  await expect(table.locator('tbody td .aic-cell-text').first()).toHaveAttribute('dir', 'auto');
  await expect(table.locator('tbody td .aic-cell-text').first()).toHaveText('Piranesi');

  const styles = await page.evaluate(() => {
    const t = document.querySelector('.aic-answer table')!;
    const q = document.querySelector('.aic-answer blockquote')!;
    const frame = document.querySelector('.aic-answer .aic-table')!;
    return {
      tableDir: getComputedStyle(t).direction,
      quoteDir: getComputedStyle(q).direction,
      theme: document.documentElement.dataset.aicTheme,
      frameBg: getComputedStyle(frame).backgroundColor,
    };
  });
  expect(styles.tableDir).toBe('rtl');
  expect(styles.quoteDir).toBe('rtl');
  expect(styles.theme).toBe('dark');
  expect(styles.frameBg).not.toBe('rgb(255, 255, 255)');
});

test('Web Components render styled tables and quotations inside their Shadow DOM', async ({ page }) => {
  const answer = '| Book | Pages |\n|---|---:|\n| Piranesi | 272 |\n\n> A calm read.';
  await stubWallet(page, answer);
  await page.goto('/elements.html');

  const inline = page.locator('aiconnect-chat[variant="inline"]');
  await inline.getByRole('textbox', { name: 'Ask a question' }).fill('Show a table');
  await inline.getByRole('button', { name: 'Send' }).click();

  await expect(inline.locator('.aic-answer table thead th')).toHaveText(['Book', 'Pages']);
  await expect(inline.locator('.aic-answer table tbody td')).toHaveText(['Piranesi', '272']);
  await expect(inline.locator('.aic-answer blockquote')).toContainText('A calm read.');

  const border = await inline.locator('.aic-answer .aic-table').evaluate(
    (el) => parseFloat(getComputedStyle(el).borderTopWidth),
  );
  expect(border).toBeGreaterThanOrEqual(1);
});
