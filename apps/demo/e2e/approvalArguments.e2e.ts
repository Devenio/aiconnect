// An approval card shows every argument its Approve sends, in the modules playground in Ask with the TensorPass
// gateway played. The catalog holds no book with an empty title, so the card shows the call's arguments in place of
// the shop's own details. On main at e699fdb (0.1.27), 24 December 2026, the card left out each argument that was
// null or an empty text and drew no field for this order, while Approve ran it with the title "" and the copies null.

import { expect, test } from '@playwright/test';
import { playGateway, signedIn, SITE_KEY } from './playedGateway.ts';
import type { PlayedRequest } from './playedGateway.ts';

test('the card shows an argument that is null or an empty text, which Approve sends', async ({ page, context }) => {
  const requests: PlayedRequest[] = [];
  const order = { id: 'a1', name: 'place_order', arguments: { title: '', copies: null } };
  await playGateway(context, { active: true, script: (request) => {
    requests.push(request);
    return request.messages.at(-1)!.role === 'user' ? { calls: [order] } : 'There is no such book.';
  } });
  await signedIn(page);
  await page.goto(`/?module=inline&approval=ask&siteKey=${SITE_KEY}`);
  await page.getByRole('textbox', { name: 'Ask a question' }).fill('Order it');
  await page.keyboard.press('Enter');

  const card = page.locator('.aic-approval[data-state="pending"]');
  await expect(card).toContainText('Approve this action? Order a book');
  await expect(card.locator('.aic-approval-fields dt')).toHaveText(['title', 'copies']);
  await expect(card.locator('.aic-approval-fields dd')).toHaveText(['""', 'null']);
  await card.getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(page.locator('.aic-answer').last()).toHaveText('There is no such book.');
  const result = requests[1].messages.find((message) => message.role === 'tool')?.content;
  expect(result).toContain('Tool error: The catalog holds no book titled "".');
});
