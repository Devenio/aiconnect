import assert from 'node:assert/strict';
import test from 'node:test';
import { longNumbers } from './longNumbers.mjs';

test('a whole number JavaScript rounds is found once, as the server wrote it', () => {
  const text = '{"id":1234567890123456789,"parent":{"id":1234567890123456789},"others":[-9007199254740993]}';
  assert.deepEqual(longNumbers(text), ['1234567890123456789', '-9007199254740993']);
});

test('ordinary numbers, digits inside a string and a plain text are left alone', () => {
  assert.deepEqual(longNumbers('{"id":9007199254740991,"price":12.3456789012345678901,"far":1e21}'), []);
  assert.deepEqual(longNumbers('{"card":"say \\"1234567890123456789\\"","sku":"1234567890123456789"}'), []);
  assert.deepEqual(longNumbers('Order 1234567890123456789 was sent.'), []);
});
