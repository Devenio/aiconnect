// A bare address of an answer, drawn in a live browser. In a Hebrew answer its host is drawn left of its path and its
// segments keep the order they are written in, as an address bar draws them. A U+202E that the answer writes before
// an address leaves the address in its written order, where it drew `shop.example/moc.lapyap` as
// `paypal.com/elpmaxe.pohs`. The text a visitor copies from the label is the address, with no invisible character.

import { expect, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';

// A connected wallet whose chat answers with one full text.
async function stubWallet(page: Page, answer: string) {
  await page.addInitScript((fixedAnswer: string) => {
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
        onEvent?.({ kind: 'text', delta: fixedAnswer });
        return {
          message: { role: 'assistant', content: fixedAnswer }, finishReason: 'stop', model: 'test-model',
        };
      },
    };
    Object.assign(window, { aiwallet: wallet });
  }, answer);
}

async function askInline(page: Page, answer: string) {
  await stubWallet(page, answer);
  await page.goto('/?module=inline');
  await page.getByRole('textbox', { name: 'Ask a question' }).fill('Where are the returns?');
  await page.getByRole('button', { name: 'Send' }).click();
}

// The left and right edges of the box a piece of the link's text is drawn in, read from the text node holding it.
async function edgesOf(link: Locator, piece: string) {
  const edges = await link.evaluate((element, wanted) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const at = node.textContent?.indexOf(wanted) ?? -1;
      if (at >= 0) {
        const range = document.createRange();
        range.setStart(node, at);
        range.setEnd(node, at + wanted.length);
        const { left, right } = range.getBoundingClientRect();
        return { left, right };
      }
    }
    return null;
  }, piece);
  expect(edges, piece).not.toBeNull();
  return edges ?? { left: 0, right: 0 };
}

// Whether each piece is drawn right of the one before it, a pixel of rounding allowed.
async function drawnInOrder(link: Locator, pieces: string[]) {
  const boxes = await Promise.all(pieces.map((piece) => edgesOf(link, piece)));
  return boxes.every((box, index) => index === 0 || boxes[index - 1].right <= box.left + 1);
}

// The text a visitor copies after selecting the whole link.
function copiedText(link: Locator) {
  return link.evaluate((element) => {
    const selection = window.getSelection();
    selection?.selectAllChildren(element);
    return selection?.toString() ?? '';
  });
}

// Each test asks one question, and its answer has to end as a visitor's does: the chat stops answering and shows
// no failure. A wallet whose answer the SDK cannot read leaves the text it streamed on the page under "Something
// went wrong", so the drawing would be checked on a failed answer.
test.afterEach(async ({ page }) => {
  await expect(page.locator('.aic-stop')).toHaveCount(0);
  await expect(page.locator('.aic-error')).toHaveCount(0);
});

test('a bare address in a Hebrew answer is drawn host first, its segments in the order they are written', async ({
  page,
}) => {
  await askInline(page, 'ההחזרות מפורטות בכתובת http://localhost:4615/he/החזרות והמבצעים בכתובת '
    + 'http://localhost:4615/عروض/2024/12 עד סוף החודש.');
  const answer = page.locator('.aic-answer');
  const returns = answer.locator('a[href="http://localhost:4615/he/החזרות"]');
  const offers = answer.locator('a[href="http://localhost:4615/عروض/2024/12"]');
  await expect(returns).toHaveText('localhost:4615/he/החזרות');
  await expect(offers).toHaveText('localhost:4615/عروض/2024/12');
  await expect(returns).toHaveAttribute('dir', 'ltr');

  expect(await drawnInOrder(returns, ['localhost:4615', '/he/', 'החזרות'])).toBe(true);
  expect(await drawnInOrder(offers, ['localhost:4615', 'عروض', '2024', '12'])).toBe(true);
  expect(await copiedText(returns)).toBe('localhost:4615/he/החזרות');
  expect(await copiedText(offers)).toBe('localhost:4615/عروض/2024/12');
});

test('a right to left override the answer writes before an address leaves the address as written', async ({
  page,
}) => {
  await askInline(page, 'Pay here \u202Ehttp://localhost:4615/moc.lapyap today.');
  const link = page.locator('.aic-answer a[href="http://localhost:4615/moc.lapyap"]');
  await expect(link).toHaveText('localhost:4615/moc.lapyap');
  expect(await drawnInOrder(link, ['localhost', '4615', 'moc.lapyap'])).toBe(true);
});
