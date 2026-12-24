// A tool call's card shows the call its Approve runs, in the modules playground in Ask with the TensorPass gateway
// played through `script`. The played stream names no call id, and on main at 9d8e164, 23 December 2026, the SDK
// numbered each answer's calls from `call_0` (openAiWire.ts): the first answer asks for one copy of Piranesi, which
// the visitor approves, and the second answer of the same question for five copies of The Hobbit, whose card showed
// Piranesi while its Approve ordered The Hobbit. The second call now gets `call_1`, its card shows The Hobbit, and the
// model reads each order's result under its own call's id.

import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { playGateway, signedIn, SITE_KEY } from './playedGateway.ts';
import type { PlayedAnswer, PlayedCall, PlayedRequest } from './playedGateway.ts';

// A call the stream sends with no `id`: JSON.stringify leaves the undefined field out.
const withoutId = (title: string, copies: number): PlayedCall => (
  { id: undefined as unknown as string, name: 'place_order', arguments: { title, copies } });

interface WireMessage {
  role: string;
  content: unknown;
  tool_call_id?: string;
  tool_calls?: { id: string; function: { name: string; arguments: string } }[];
}

async function ask(page: Page, question: string) {
  await page.getByRole('textbox', { name: 'Ask a question' }).fill(question);
  await page.keyboard.press('Enter');
}

test('the card of the second order a question asks for shows that order, which its Approve places', async ({
  page, context,
}) => {
  const requests: PlayedRequest[] = [];
  const script = (request: PlayedRequest): PlayedAnswer => {
    requests.push(request);
    const results = request.messages.filter((message) => message.role === 'tool').length;
    if (results === 0) {
      return { calls: [withoutId('Piranesi', 1)] };
    }
    return results === 1 ? { calls: [withoutId('The Hobbit', 5)] } : 'Done.';
  };
  await playGateway(context, { active: true, script });
  await signedIn(page);
  await page.goto(`/?module=inline&approval=ask&siteKey=${SITE_KEY}`);

  await ask(page, 'Order Piranesi, then five copies of The Hobbit');
  const card = page.locator('.aic-approval[data-state="pending"]');
  await expect(card).toContainText('Piranesi');
  await card.getByRole('button', { name: 'Approve', exact: true }).click();
  await expect.poll(() => requests.length).toBe(2);
  await expect(card).toContainText('The Hobbit');
  await expect(card).not.toContainText('Piranesi');
  await card.getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(page.locator('.aic-answer').last()).toHaveText('Done.');

  const messages = requests.at(-1)!.messages as WireMessage[];
  const calls = messages.flatMap((message) => (message.tool_calls ?? [])
    .map((call) => `${call.id} ${call.function.name}(${call.function.arguments})`));
  const results = messages.filter((message) => message.role === 'tool')
    .map((message) => `${message.tool_call_id} ${/"title":"[^"]+"/.exec(String(message.content))?.[0]}`);
  expect(calls).toEqual([
    'call_0 place_order({"title":"Piranesi","copies":1})',
    'call_1 place_order({"title":"The Hobbit","copies":5})',
  ]);
  expect(results).toEqual(['call_0 "title":"Piranesi"', 'call_1 "title":"The Hobbit"']);
});
