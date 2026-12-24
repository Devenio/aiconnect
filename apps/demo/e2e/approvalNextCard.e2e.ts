// A click meant for one approval card answers no other, in the modules playground in Ask with the TensorPass gateway
// played. The model asks for four orders at once, so each next card comes in under the pointer about 10 ms after the
// visitor answered the one before. On main at e699fdb (0.1.27), 24 December 2026, the second click of a double click
// on Approve approved the next order too. Two clicks of detail 1, 100 ms apart, stand for a double tap, which WebKit
// and Firefox give as two clicks of detail 1 in Playwright 1.65.1, and with the second click of a double click
// ignored they still approved the next order. Enter and Space on a focused Approve, whose clicks have a detail of 0,
// still approve its own order.

import { expect, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { playGateway, signedIn, SITE_KEY } from './playedGateway.ts';
import type { PlayedCall, PlayedRequest } from './playedGateway.ts';

const order = (id: string, title: string, copies: number): PlayedCall => (
  { id, name: 'place_order', arguments: { title, copies } });

const ORDERS = [
  order('a1', 'Piranesi', 1), order('a2', 'The Hobbit', 5), order('a3', 'Gilead', 2),
  order('a4', 'Project Hail Mary', 3),
];

// The middle of the card's Approve, once it takes a click.
async function approveMiddle(card: Locator) {
  const approve = card.getByRole('button', { name: 'Approve', exact: true });
  await expect(approve).toBeEnabled();
  const { x, y, width, height } = (await approve.boundingBox())!;
  return { x: x + width / 2, y: y + height / 2 };
}

async function ask(page: Page, question: string) {
  await page.getByRole('textbox', { name: 'Ask a question' }).fill(question);
  await page.keyboard.press('Enter');
}

test('a double click or a double tap on Approve approves its own card, and Enter and Space still approve', async ({
  page, context,
}) => {
  const requests: PlayedRequest[] = [];
  await playGateway(context, { active: true, script: (request) => {
    requests.push(request);
    return request.messages.at(-1)!.role === 'user' ? { calls: ORDERS } : 'Done.';
  } });
  await signedIn(page);
  await page.goto(`/?module=inline&approval=ask&siteKey=${SITE_KEY}`);
  await ask(page, 'Order Piranesi, The Hobbit, Gilead and Project Hail Mary');
  const card = page.locator('.aic-approval[data-state="pending"]');
  const approved = page.locator('.aic-tool-approved');

  await expect(card).toContainText('Piranesi');
  const first = await approveMiddle(card);
  await page.mouse.dblclick(first.x, first.y, { delay: 60 });
  await expect(approved).toHaveCount(1);
  await expect(card).toContainText('The Hobbit');

  const second = await approveMiddle(card);
  await page.mouse.click(second.x, second.y);
  await page.waitForTimeout(100);
  await page.mouse.click(second.x, second.y);
  await expect(approved).toHaveCount(2);
  await expect(card).toContainText('Gilead');

  const approve = card.getByRole('button', { name: 'Approve', exact: true });
  await expect(approve).toBeEnabled();
  await approve.focus();
  await page.keyboard.press('Enter');
  await expect(card).toContainText('Project Hail Mary');
  await expect(approve).toBeEnabled();
  await approve.focus();
  await page.keyboard.press('Space');
  await expect(page.locator('.aic-answer').last()).toHaveText('Done.');
  await expect(approved).toHaveCount(4);

  expect(requests).toHaveLength(2);
  const placed = (content: unknown) => /"order":\d+,"title":"[^"]+","copies":\d/.exec(String(content))?.[0];
  const results = requests[1].messages.filter((message) => message.role === 'tool')
    .map((message) => `${message.tool_call_id} ${placed(message.content)}`);
  expect(results).toEqual([
    'a1 "order":1,"title":"Piranesi","copies":1',
    'a2 "order":2,"title":"The Hobbit","copies":5',
    'a3 "order":3,"title":"Gilead","copies":2',
    'a4 "order":4,"title":"Project Hail Mary","copies":3',
  ]);
});
