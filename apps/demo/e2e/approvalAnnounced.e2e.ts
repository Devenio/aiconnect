// A tool call that waits for the visitor, in each module, the gateway played: an alert says it outside the busy region
// that holds the card, since a screen reader holds back what a busy region gains, and it empties once the visitor
// answered. A second call of the same answer is said again, although its words are the same.

import { expect, test } from '@playwright/test';
import { playGateway, signedIn, SITE_KEY } from './playedGateway.ts';
import type { PlayedCall } from './playedGateway.ts';

// The button that opens each module, for those the page does not show at once.
const OPENERS: Record<string, string | null> = {
  inline: null, panel: '.aic-launcher', popup: '.aic-fab', page: '.aic-launcher', search: null,
};

const order = (id: string, title: string): PlayedCall => ({ id, name: 'place_order', arguments: { title } });

for (const [module, opener] of Object.entries(OPENERS)) {
  test(`${module}: an alert says that a call waits for the visitor`, async ({ page, context }) => {
    await playGateway(context, { active: true, script: (request) => (request.messages.at(-1)!.role === 'tool'
      ? 'Your orders are placed.'
      : { text: 'I will order both.', calls: [order('o1', 'Piranesi'), order('o2', 'Gilead')] }) });
    await signedIn(page);
    await page.goto(`/?module=${module}&approval=ask&siteKey=${SITE_KEY}`);
    if (opener) {
      await page.locator(opener).click();
    }
    await page.locator('.aic-composer textarea, .aic-search-input').first().fill('Order both');
    await page.keyboard.press('Enter');

    const approve = page.locator('.aic-approval[data-state="pending"]')
      .getByRole('button', { name: 'Approve', exact: true });
    await expect(approve.first()).toBeVisible();
    const alert = page.locator('.aic-module [aria-live="assertive"]');
    await expect(alert).toHaveText('Approve this action? Order a book');
    expect(await alert.evaluate((node) => node.closest('[aria-busy]'))).toBeNull();

    // What the alert gains from the first approval on, which is what a screen reader says.
    await alert.evaluate((node) => {
      const gained: (string | null)[] = [];
      (globalThis as { gained?: unknown }).gained = gained;
      new MutationObserver((changes) => changes.forEach((change) => change.addedNodes.forEach(
        (added) => gained.push(added.textContent)))).observe(node, { childList: true, subtree: true });
    });
    await approve.first().click();
    await expect.poll(() => page.evaluate(() => (globalThis as { gained?: unknown }).gained))
      .toEqual(['Approve this action? Order a book']);
    await approve.first().click();
    await expect(page.locator('.aic-answer').last()).toContainText('Your orders are placed.');
    await expect(alert).toBeEmpty();
  });
}
