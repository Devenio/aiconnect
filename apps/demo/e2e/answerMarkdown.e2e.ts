// The answer's light Markdown in a live browser: a heading without its closing hashes, a numbered recipe whose
// explanation lines stay inside their step, a `<br>` that breaks a cell's line, bold words that hold italic ones,
// escapes shown without their backslash, autolinks shown without their brackets, and the steps written under a step
// drawn inside it. While the answer streams, bold words whose italic ones have not closed show no italics, and an item
// moves under the item above it once its indentation arrives.

import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';

interface StreamWindow extends Window {
  __pushChunk?: (delta: string) => void;
  __finishStream?: () => void;
}

// A connected wallet whose chat answers with one full text, or with the chunks the test pushes when none is given.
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

async function ask(page: Page, question: string) {
  await page.getByRole('textbox', { name: 'Ask a question' }).fill(question);
  await page.getByRole('button', { name: 'Send' }).click();
}

// Each test asks one question, and its answer has to end as a visitor's does: the chat stops answering and shows
// no failure. A wallet whose answer the SDK cannot read leaves the text it streamed on the page under "Something
// went wrong", so the drawing would be checked on a failed answer.
test.afterEach(async ({ page }) => {
  await expect(page.locator('.aic-stop')).toHaveCount(0);
  await expect(page.locator('.aic-error')).toHaveCount(0);
});

test('headings, recipe steps, cell breaks, nested emphasis, escapes and autolinks draw as GitHub draws them', async ({
  page,
}) => {
  const answer = [
    '## Shipping ##',
    '',
    '1. **Preheat**',
    '   Set the oven to 200°C.',
    '',
    '2. **Bake**',
    '   Bake for 20 minutes.',
    '',
    '| Plan | Storage |',
    '|---|---|',
    '| Basic | **1 user<br>5 GB** |',
    '',
    '**I\'d pick *Piranesi* tonight**, at \\$30 for file\\_name, **5 \\* 3 = 15**.',
    '',
    // The answer guard holds back an address the site's tools did not give, so the autolink leads to the site.
    'Read it at <http://localhost:4615/books/piranesi>, or at [**the shelf**](/books).',
  ].join('\n');
  await stubWallet(page, answer);
  await page.goto('/?module=inline');
  await ask(page, 'Plan my evening');

  const text = page.locator('.aic-answer');
  await expect(text.locator('.aic-answer-heading')).toHaveText('Shipping');
  const steps = text.locator('ol > li');
  await expect(steps).toHaveCount(2);
  await expect(steps.nth(0)).toHaveText('Preheat\nSet the oven to 200°C.');
  await expect(steps.nth(1).locator('strong')).toHaveText('Bake');

  const cell = text.locator('.aic-table tbody td').nth(1);
  await expect(cell.locator('strong')).toHaveText('1 user\n5 GB');
  // innerText keeps a line break only where the browser draws one.
  expect(await cell.evaluate((element) => (element as HTMLElement).innerText)).toBe('1 user\n5 GB');

  const sentence = text.locator('p').filter({ hasText: 'tonight' });
  await expect(sentence.locator('strong').first().locator('em')).toHaveText('Piranesi');
  await expect(sentence).toHaveText('I\'d pick Piranesi tonight, at $30 for file_name, 5 * 3 = 15.');
  await expect(sentence.locator('strong').nth(1)).toHaveText('5 * 3 = 15');

  const links = text.locator('p').filter({ hasText: 'Read it at' });
  await expect(links).toHaveText('Read it at localhost:4615/books/piranesi, or at the shelf.');
  await expect(links.locator('a').first()).toHaveAttribute('href', 'http://localhost:4615/books/piranesi');
});

test('Arabic questions, headings and paragraphs align right, while Latin text stays left', async ({ page }) => {
  await stubWallet(page, [
    '# العنوان الأول', '**عنوان بخط عريض**', 'هذه فقرة بالعربية.', '- نقطة', '1. خطوة', 'English.', 'En français.',
  ].join('\n\n'));
  await page.goto('/?module=inline');
  // Reproduce the fixed alignment Firefox gives every <li> even in browsers that inherit "start".
  await page.addStyleTag({ content: 'li { text-align: left; }' });
  await ask(page, 'ما هي الخطوات اللازمة لإعداد هذه الوصفة في المنزل؟\nشكرا');

  const blocks = page.locator('.aic-question, .aic-answer p, .aic-answer li');
  await expect(blocks.last()).toHaveText('En français.');
  // Measure the last line's words, not the direction inherited from the module: unicode-bidi can draw them the
  // other way. The question's box fits its longest line, so only its short last line shows a side.
  const sides = await blocks.evaluateAll((elements) => elements.map((element) => {
    const range = document.createRange();
    range.selectNodeContents(element.classList.contains('aic-question') ? element.lastChild! : element);
    const words = [...range.getClientRects()].at(-1)!;
    const box = element.getBoundingClientRect();
    return box.right - words.right < words.left - box.left ? 'right' : 'left';
  }));
  expect(sides).toEqual(['right', 'right', 'right', 'right', 'right', 'right', 'left', 'left']);
});

test('while bold words stream, an italic word shows only once its closing asterisk arrives', async ({ page }) => {
  await stubWallet(page);
  await page.goto('/?module=inline');
  await ask(page, 'Pick a book');
  const push = (delta: string) => page.evaluate((chunk) => (window as StreamWindow).__pushChunk?.(chunk), delta);
  const text = page.locator('.aic-answer');

  await push('**I\'d pick *Pira');
  await expect(text).toContainText('**I\'d pick *Pira');
  await expect(text.locator('em')).toHaveCount(0);
  await push('nesi* tonight');
  await expect(text.locator('em')).toHaveText('Piranesi');
  await push('**\n\n| A |\n|---|\n| 1 user<b');
  await expect(text.locator('.aic-table tbody td')).toHaveText('1 user<b');
  await push('r>5 GB |');
  await expect(text.locator('.aic-table tbody td')).toHaveText('1 user\n5 GB');
  await page.evaluate(() => (window as StreamWindow).__finishStream?.());
  await expect(text.locator('strong em')).toHaveText('Piranesi');
});

test('the steps written under a step are drawn inside it, and the step after them keeps its number', async ({
  page,
}) => {
  await stubWallet(page);
  await page.goto('/?module=inline');
  await ask(page, 'How do I bake it?');
  const push = (delta: string) => page.evaluate((chunk) => (window as StreamWindow).__pushChunk?.(chunk), delta);
  const steps = page.locator('.aic-answer > ol > li');

  await push('1. Mix the dough\n   1. Weigh the flour\n   2. Add the water\n2. Bake it\n   - at 200°C\n');
  await expect(steps).toHaveCount(2);
  await expect(steps.nth(0).locator('> ol > li')).toHaveText(['Weigh the flour', 'Add the water']);
  await expect(steps.nth(1).locator('> bdi')).toHaveText('Bake it');
  await expect(steps.nth(1).locator('> ul > li')).toHaveText('at 200°C');
  await push('   ');
  await push('- for 20 minutes');
  await expect(steps.nth(1).locator('> ul > li')).toHaveText(['at 200°C', 'for 20 minutes']);
  await page.evaluate(() => (window as StreamWindow).__finishStream?.());
  // The browser numbers the second step 2, and draws the bullets under it as circles.
  const bullet = steps.nth(1).locator('> ul > li').first();
  expect(await bullet.evaluate((item) => getComputedStyle(item).listStyleType)).toBe('circle');
  expect(await page.locator('.aic-answer > ol').getAttribute('start')).toBe('1');
});
