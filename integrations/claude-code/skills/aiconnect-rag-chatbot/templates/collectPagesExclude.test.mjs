// The paths a site excludes stay out of the chat's index, in whatever alphabet they are written, and a path
// that could match no page stops the build.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { collectPages } from './collectPages.mjs';

const ORIGIN = 'https://shop.example';
const siteFetch = globalThis.fetch;
let sitemapPaths = [];

beforeEach(() => {
  globalThis.fetch = async (url) => {
    if (String(url).endsWith('/sitemap.xml')) {
      const entries = sitemapPaths.map((path) => `<url><loc>${ORIGIN}${path}</loc></url>`);
      return new Response(`<urlset>${entries.join('')}</urlset>`);
    }
    return new Response('<main><h1>A page</h1><p>Its text.</p></main>');
  };
});

afterEach(() => {
  globalThis.fetch = siteFetch;
});

async function indexedPaths(paths, exclude) {
  sitemapPaths = paths;
  const pages = await collectPages({ sitemapUrl: `${ORIGIN}/sitemap.xml`, origin: ORIGIN, exclude });
  return pages.map((page) => page.url);
}

test('an excluded path leaves out its page and the pages under it', async () => {
  assert.deepEqual(await indexedPaths(['/delivery', '/account', '/account/orders'], ['/account']), ['/delivery']);
});

test('an excluded path outside ASCII leaves out its page, however the sitemap encodes it', async () => {
  const encoded = encodeURI('/חשבון');
  for (const listed of ['/חשבון', encoded, encoded.toLowerCase()]) {
    assert.deepEqual(await indexedPaths(['/delivery', listed], ['/חשבון']), ['/delivery'], listed);
    assert.deepEqual(await indexedPaths(['/delivery', listed], [encoded]), ['/delivery'], listed);
  }
});

test('a page whose address is not valid percent-encoding is still read', async () => {
  assert.deepEqual(await indexedPaths(['/100%', '/account'], ['/account']), ['/100%']);
});

test('an excluded path without its leading slash stops the build', async () => {
  for (const path of ['account', 'C:/Program Files/Git/account']) {
    await assert.rejects(indexedPaths(['/delivery', '/account'], [path]), /An excluded path starts with \//);
  }
});

test('spaces and an empty entry in the list of excluded paths change nothing', async () => {
  assert.deepEqual(await indexedPaths(['/delivery', '/account', '/admin'], ['/account', ' /admin', '']), ['/delivery']);
});
