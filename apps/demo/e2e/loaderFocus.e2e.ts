// The loader's stand-in for the button of a chat that opens over the page (packages/elements/src/loader/standIn.ts).
// Reached from the keyboard, it loads the Web Components script. The chat's own button then takes its place and the
// focus it held, so Enter opens the chat. A visitor who tabbed on meanwhile keeps the focus where it went. When a
// search bar loads the script, the chat's own button takes the stand-in's place too. Each test serves a site's page
// with the loader on it, and holds the Web Components script back until it lets it go.

import { createRequire } from 'node:module';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';

const LOADER = createRequire(import.meta.url).resolve('@tensorpass/aiconnect-elements/aiconnect-loader.js');

const OVERLAYS = [
  { variant: 'panel', button: '.aic-launcher', layer: '.aic-panel' },
  { variant: 'popup', button: '.aic-fab', layer: '.aic-popup' },
  { variant: 'page', button: '.aic-launcher', layer: '.aic-page' },
];

// Opens a page with the loader and this content. The returned function lets the Web Components script go.
async function openPage(page: Page, content: string): Promise<() => void> {
  let release = () => undefined as void;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('/loader.html', (route) => route.fulfill({
    contentType: 'text/html', body: `<!doctype html><script src="/aiconnect-loader.js" defer></script>${content}`,
  }));
  await page.route('/aiconnect-loader.js', (route) => route.fulfill({ path: LOADER, contentType: 'text/javascript' }));
  await page.route('/aiconnect-elements.js', async (route) => {
    await released;
    await route.continue();
  });
  await page.goto('/loader.html');
  return release;
}

const chatOf = (variant: string) =>
  `<aiconnect-chat variant="${variant}" data-elements-src="/aiconnect-elements.js"></aiconnect-chat>`;

// Opens a page with the chat between two buttons, and tabs past the first one to the stand-in.
async function tabToStandIn(page: Page, { variant, button }: (typeof OVERLAYS)[number]): Promise<() => void> {
  const release = await openPage(page, `<button>Before</button>${chatOf(variant)}<button>After</button>`);
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await expect(page.locator(`span[data-variant] ${button}`)).toBeFocused();
  return release;
}

for (const overlay of OVERLAYS) {
  test(`${overlay.variant}: the chat's own button takes the focus of its stand-in, and Enter opens the chat`, async ({
    page,
  }) => {
    const release = await tabToStandIn(page, overlay);
    release();
    await expect(page.locator(`aiconnect-chat ${overlay.button}`)).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.locator(`aiconnect-chat ${overlay.layer}`)).toBeVisible();
  });
}

test('a visitor who tabbed on while the script loaded keeps the focus there', async ({ page }) => {
  const release = await tabToStandIn(page, OVERLAYS[0]);
  await page.keyboard.press('Tab');
  const after = page.getByRole('button', { name: 'After' });
  await expect(after).toBeFocused();
  release();
  await expect(page.locator('span[data-variant]')).toHaveCount(0);
  await expect(after).toBeFocused();
});

for (const { variant, button } of OVERLAYS) {
  test(`${variant}: a search bar that loads the script leaves one button, the chat's own`, async ({ page }) => {
    const search = '<aiconnect-search data-elements-src="/aiconnect-elements.js"></aiconnect-search>';
    const asked = page.waitForRequest('/aiconnect-elements.js');
    const release = await openPage(page, `${chatOf(variant)}${search}`);
    const standIn = page.locator('span[data-variant]');
    // The search bar is on the screen, so the script is on its way, and the stand-in stays meanwhile.
    await asked;
    await expect(standIn.locator(button)).toBeVisible();
    // Whether the chat had drawn its own button at the moment the stand-in left. The page watches before the script is
    // let through, since a script that loads at once would take the stand-in away unseen.
    const drawnFirst = await standIn.evaluateHandle((host, own) => {
      const chat = host.nextElementSibling!;
      const left = new Promise<boolean>((resolve) => {
        new MutationObserver(() => {
          if (!host.isConnected) {
            resolve(Boolean(chat.shadowRoot?.querySelector(own)));
          }
        }).observe(host.parentNode!, { childList: true });
      });
      return { left };
    }, button);
    release();
    await expect(page.locator(`aiconnect-chat ${button}`)).toBeVisible();
    await expect(standIn).toHaveCount(0);
    expect(await drawnFirst.evaluate(({ left }) => left)).toBe(true);
    await expect(page.locator(button)).toHaveCount(1);
  });
}
