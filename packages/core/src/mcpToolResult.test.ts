import assert from 'node:assert/strict';
import { test } from 'node:test';
import { linkAllowed } from './guards/answerGuard.ts';
import { toolResultContent, toolResultText } from './mcpToolResult.ts';

// 1,498 bytes as base64: 2,000 characters, the last two of them padding.
const BYTES = `${'A'.repeat(1998)}==`;

test('a result of text blocks reads as their text, one block per line', () => {
  const content = [{ type: 'text' as const, text: 'Piranesi' }, { type: 'text' as const, text: 'Circe' }];
  assert.equal(toolResultText({ content }), 'Piranesi\nCirce');
  assert.equal(toolResultText({ content: [] }), '');
});

test('structured content alone reads as its JSON, and a text block that holds it is not read twice', () => {
  const structuredContent = { title: 'Piranesi', copies: 3 };
  assert.equal(toolResultText({ content: [], structuredContent }), '{"title":"Piranesi","copies":3}');
  assert.equal(toolResultText({ content: [], structuredContent: [{ title: 'Piranesi' }] }), '[{"title":"Piranesi"}]');
  const mirrored = [{ type: 'text' as const, text: '{\n  "title": "Piranesi",\n  "copies": 3\n}' }];
  assert.equal(toolResultText({ content: mirrored, structuredContent }), mirrored[0].text);
});

test('structured content that no text block holds comes after the text', () => {
  const read = JSON.parse(toolResultText({
    content: [{ type: 'text', text: 'One book matches.' }],
    structuredContent: { title: 'Piranesi', copies: 3 },
  }));
  assert.deepEqual(read, { content: ['One book matches.'], structuredContent: { title: 'Piranesi', copies: 3 } });
});

// What the official Python SDK sends for a typed tool that returns no object: a list has one text block per item.
function typed(result: unknown, ...texts: string[]) {
  return { content: texts.map((text) => ({ type: 'text' as const, text })), structuredContent: { result } };
}

test('a value the Python SDK sends as text and again as {"result": value} is read once', () => {
  assert.equal(toolResultText(typed('Open from 9', 'Open from 9')), '{"content":["Open from 9"]}');
  assert.equal(toolResultText(typed(42, '42')), '{"content":["42"]}');
  assert.equal(toolResultText(typed(['Piranesi', 'Circe'], 'Piranesi', 'Circe')), '{"content":["Piranesi","Circe"]}');
  const row = { title: 'Piranesi', copies: 3 };
  const text = JSON.stringify(row, null, 2);
  assert.deepEqual(JSON.parse(toolResultText(typed([row, row], text, text))), { content: [row, row] });
});

test('a value sent twice whose one text is JSON reads as that text, with every digit of a long id', () => {
  const text = '{"id": 1234567890123456789}';
  assert.equal(toolResultText(typed(text, text)), text);
  // FastMCP sends a whole list as one text.
  assert.equal(toolResultText(typed([42, 17], '[42,17]')), '[42,17]');
});

test('an address in a value the Python SDK sends twice stays a link the answer may give', () => {
  const url = 'https://books.example/piranesi';
  const row = JSON.stringify({ url });
  for (const result of [typed(url, url), typed(row, row), typed([{ url }, { url }], row, row)]) {
    assert.ok(linkAllowed(url, { toolResults: [toolResultText(result)] }), JSON.stringify(result));
  }
});

test('structured content that holds more than the text blocks is kept beside them', () => {
  const content = [{ type: 'text' as const, text: 'Open' }];
  for (const structuredContent of [{ result: ['Open', null] }, { result: [['Open']] }, { result: 'Open', until: 18 }]) {
    const read = JSON.parse(toolResultText({ content, structuredContent }));
    assert.deepEqual(read, { content: ['Open'], structuredContent });
  }
});

test('an embedded text resource gives its text with its address and type', () => {
  const read = JSON.parse(toolResultText({ content: [{
    type: 'resource',
    resource: { uri: 'https://bookshop.example/returns', mimeType: 'text/plain', text: 'Returns within 30 days' },
  }] }));
  assert.deepEqual(read.content, [{
    type: 'resource', uri: 'https://bookshop.example/returns', mimeType: 'text/plain', text: 'Returns within 30 days',
  }]);
});

test('an embedded binary resource says what it is, without its bytes', () => {
  const text = toolResultText({ content: [{
    type: 'resource', resource: { uri: 'https://bookshop.example/catalog.pdf', mimeType: 'application/pdf', blob: BYTES },
  }] });
  assert.ok(!text.includes(BYTES.slice(0, 40)));
  assert.deepEqual(JSON.parse(text).content, [{
    type: 'resource', uri: 'https://bookshop.example/catalog.pdf', mimeType: 'application/pdf', size: 1498,
    data: 'not included',
  }]);
});

test('a resource link gives its name, title, address, description and type', () => {
  const link = {
    type: 'resource_link' as const, name: 'manual.pdf', title: 'Assembly manual', uri: 'https://shop.example/manual.pdf',
    description: 'How to build the shelf', mimeType: 'application/pdf',
  };
  assert.deepEqual(JSON.parse(toolResultText({ content: [link] })).content, [link]);
});

test('an image and a sound say their type and size, without their bytes', () => {
  const text = toolResultText({ content: [
    { type: 'text', text: 'The cover and the audio sample:' },
    { type: 'image', data: BYTES, mimeType: 'image/png' },
    { type: 'audio', data: 'UklGRg==', mimeType: 'audio/wav' },
  ] });
  assert.ok(!text.includes(BYTES.slice(0, 40)) && !text.includes('UklGRg'));
  assert.deepEqual(JSON.parse(text).content, [
    'The cover and the audio sample:',
    { type: 'image', mimeType: 'image/png', size: 1498, data: 'not included' },
    { type: 'audio', mimeType: 'audio/wav', size: 4, data: 'not included' },
  ]);
});

test('a text block in JSON keeps its fields beside other blocks, so its links stay the tool\'s own', () => {
  const text = toolResultText({ content: [
    { type: 'text', text: '{"title":"Piranesi","url":"https://bookshop.example/piranesi"}' },
    { type: 'resource_link', name: 'Assembly manual', uri: 'https://shop.example/manual.pdf' },
    { type: 'resource', resource: { uri: 'https://bookshop.example/returns', text: 'Returns within 30 days' } },
  ] });
  const context = { toolResults: [text] };
  assert.ok(linkAllowed('https://bookshop.example/piranesi', context));
  assert.ok(linkAllowed('https://shop.example/manual.pdf', context));
  assert.ok(linkAllowed('https://bookshop.example/returns', context));
  assert.ok(!linkAllowed('https://elsewhere.example/', context));
});

test('a block of a type this client does not know still leaves its type', () => {
  const content = [{ type: 'hologram' }] as unknown as Parameters<typeof toolResultText>[0]['content'];
  assert.deepEqual(JSON.parse(toolResultText({ content })).content, [{ type: 'hologram', data: 'not included' }]);
});

test('for a model that reads images, an image result reads as parts, one per block, in the order of the blocks', () => {
  const result = {
    content: [
      { type: 'text' as const, text: 'The cover of Piranesi' },
      { type: 'image' as const, data: 'aGk=', mimeType: 'image/png' },
      { type: 'resource_link' as const, uri: 'https://bookshop.example/piranesi', name: 'Piranesi' },
      { type: 'audio' as const, data: BYTES, mimeType: 'audio/mpeg' },
    ],
    structuredContent: { title: 'Piranesi' },
  };
  assert.deepEqual(toolResultContent(result, true), [
    { type: 'text', text: 'The cover of Piranesi' },
    { type: 'image', url: 'data:image/png;base64,aGk=' },
    { type: 'text', text: '{"type":"resource_link","name":"Piranesi","uri":"https://bookshop.example/piranesi"}' },
    { type: 'text', text: '{"type":"audio","mimeType":"audio/mpeg","size":1498,"data":"not included"}' },
    { type: 'text', text: '{"structuredContent":{"title":"Piranesi"}}' },
  ]);
  assert.equal(toolResultContent(result, false), toolResultText(result));
  const text = { content: [{ type: 'text' as const, text: 'No cover' }] };
  assert.equal(toolResultContent(text, true), 'No cover');
});

test('an image block whose media type names no image reads as its JSON, with its data left out', () => {
  for (const mimeType of ['', 'image/png,text/html', 'image/png;charset=x', 'text/html', 'image']) {
    const result = { content: [{ type: 'image' as const, data: BYTES, mimeType }] };
    assert.deepEqual(toolResultContent(result, true), [
      { type: 'text', text: JSON.stringify({ type: 'image', mimeType, size: 1498, data: 'not included' }) },
    ]);
  }
});
