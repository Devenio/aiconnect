// Pages a site tells apart by their query string alone, such as /product?id=1 and /product?id=2, each reach the index
// with their own text and the address that opens them.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { collectPages } from './collectPages.mjs';
import { buildIndex, pageText, searchIndex } from './siteIndex.mjs';

const ORIGIN = 'https://shop.example';
const LOCAL = 'http://localhost:3000';
const PAGES = {
  '/product': '<main><h1>Our shop</h1><p>Pick a product.</p></main>',
  '/product?id=1': '<main><h1>Two person tent</h1><p>It weighs 2 kg.</p></main>',
  '/product?id=2&lang=en': '<main><h1>Head torch</h1><p>It runs for 40 hours.</p></main>',
  '/delivery': '<main><h1>Delivery</h1><p>It takes two days.</p></main>',
  '/index.php?q=%D7%97%D7%A9%D7%91%D7%95%D7%9F': '<main><h1>חשבון</h1><p>Your orders.</p></main>',
  '/index.php?route=account': '<main><h1>Your account</h1><p>Sign in.</p></main>',
};
const siteFetch = globalThis.fetch;
let sitemapPaths = [];

beforeEach(() => {
  globalThis.fetch = async (url) => {
    const { origin, pathname, search } = new URL(url);
    if (pathname === '/sitemap.xml') {
      const entries = sitemapPaths.map((path) => `<url><loc>${ORIGIN}${path.replaceAll('&', '&amp;')}</loc></url>`);
      return new Response(`<urlset>${entries.join('')}</urlset>`);
    }
    assert.equal(origin, LOCAL, 'a page is read from the running copy of the site');
    const html = PAGES[pathname + search];
    return new Response(html ?? '', { status: html ? 200 : 404 });
  };
});

afterEach(() => {
  globalThis.fetch = siteFetch;
});

function collect(paths, exclude) {
  sitemapPaths = paths;
  return collectPages({ sitemapUrl: `${LOCAL}/sitemap.xml`, origin: LOCAL, exclude });
}

test('pages that differ by their query string alone are each read and found by their own address', async () => {
  const index = buildIndex(await collect(['/product?id=1', '/product?id=2&lang=en', '/delivery']));
  assert.deepEqual(index.passages.map(({ url, title }) => [url, title]), [
    ['/product?id=1', 'Two person tent'],
    ['/product?id=2&lang=en', 'Head torch'],
    ['/delivery', 'Delivery'],
  ]);
  const [found] = searchIndex(index, 'torch');
  assert.equal(found.url, '/product?id=2&lang=en');
  assert.match(pageText(index, found.url).text, /40 hours/);
});

test('an excluded path leaves out its pages whatever their query string', async () => {
  const pages = await collect(['/product?id=1', '/product?id=2&lang=en', '/delivery'], ['/product']);
  assert.deepEqual(pages.map(({ url }) => url), ['/delivery']);
});

test('an excluded path may name a query string, for a site that serves every page from one path', async () => {
  const pages = await collect(['/index.php?route=account', '/delivery'], ['/index.php?route=account']);
  assert.deepEqual(pages.map(({ url }) => url), ['/delivery']);
  const hebrew = await collect(['/index.php?q=%D7%97%D7%A9%D7%91%D7%95%D7%9F', '/delivery'], ['/index.php?q=חשבון']);
  assert.deepEqual(hebrew.map(({ url }) => url), ['/delivery']);
});
