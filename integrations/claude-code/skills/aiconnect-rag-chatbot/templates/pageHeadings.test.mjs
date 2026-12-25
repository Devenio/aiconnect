// The rag-chatbot template's index: a page read whole keeps the section headings its passages sit under.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildIndex, pageText, searchIndex } from './siteIndex.mjs';

const pricing = {
  url: '/pricing',
  title: 'Pricing',
  text: [
    '# Pricing', 'All prices are in US dollars and exclude tax.',
    '## Starter plan', 'Up to 3 users. 10 dollars a month.',
    '## Business plan', 'Up to 50 users. 40 dollars a month.',
    '## Enterprise plan', 'Unlimited users. Contact sales for a quote.',
  ].join('\n\n'),
};

test('a page read whole names the section each paragraph sits under', () => {
  const index = buildIndex([pricing]);
  assert.equal(pageText(index, '/pricing').text, [
    'Pricing', 'All prices are in US dollars and exclude tax.',
    'Starter plan', 'Up to 3 users. 10 dollars a month.',
    'Business plan', 'Up to 50 users. 40 dollars a month.',
    'Enterprise plan', 'Unlimited users. Contact sales for a quote.',
  ].join('\n\n'));
  assert.equal(pageText(index, '/missing'), null);
});

test('a section cut into several passages writes its heading once, also in an index read back from JSON', () => {
  const paragraph = (n) => `Paragraph ${n} of the delivery section. `
    + 'It explains how the parcel travels from the workshop to the depot. '.repeat(8);
  const page = {
    url: '/delivery',
    title: 'Delivery',
    text: [
      '## Delivery', ...Array.from({ length: 6 }, (_, n) => paragraph(n + 1)), '## Returns', 'Returns within 30 days.',
    ].join('\n\n'),
  };
  const index = JSON.parse(JSON.stringify(buildIndex([page])));
  const passages = index.passages.filter((passage) => passage.heading === 'Delivery');
  assert.ok(passages.length > 1, 'the delivery section is cut into several passages');
  const lines = pageText(index, '/delivery').text.split('\n\n');
  assert.equal(lines.filter((line) => line === 'Delivery').length, 1);
  assert.equal(lines.filter((line) => line === 'Returns').length, 1);
  assert.ok(lines.indexOf('Returns') > lines.findIndex((line) => line.startsWith('Paragraph 6')));
});

test('a title under another title keeps both, and a title that comes back in another section is written again', () => {
  const text = [
    '## Starter plan', '### Price', '10 dollars a month.', '## Business plan', '### Price', '40 dollars a month.',
  ].join('\n\n');
  const index = JSON.parse(JSON.stringify(buildIndex([{ url: '/plans', title: 'Plans', text }])));
  assert.equal(pageText(index, '/plans').text, [
    'Starter plan', 'Price', '10 dollars a month.', 'Business plan', 'Price', '40 dollars a month.',
  ].join('\n\n'));
});

test('search results keep each passage text as it was, without its heading written into it', () => {
  const index = buildIndex([pricing]);
  const [hit] = searchIndex(index, 'business plan users', 1);
  assert.equal(hit.heading, 'Business plan');
  assert.equal(hit.text, 'Up to 50 users. 40 dollars a month.');
});
