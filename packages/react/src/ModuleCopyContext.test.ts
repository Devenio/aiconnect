// The copy both providers read: a code the modules ship gives its words, a regional tag such as `ar-EG` from
// `navigator.language` gives the words of its language as the Web Components' locale attribute does, and a code
// whose language the modules do not ship gives English and one console error, where its copy was undefined and
// the providers threw on its reading direction.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { moduleCopyOf } from './ModuleCopyContext.ts';
import { builtInModuleMessages } from './moduleMessages.ts';
import type { Locale } from './pickerMessages.ts';

test('a shipped code gives its own words, and no code gives English', (t) => {
  const error = t.mock.method(console, 'error', () => undefined);
  assert.deepEqual(moduleCopyOf('he'), { locale: 'he', moduleMessages: builtInModuleMessages.he });
  assert.deepEqual(moduleCopyOf(), { locale: 'en', moduleMessages: builtInModuleMessages.en });
  assert.equal(moduleCopyOf('ar', { send: 'أرسل' }).moduleMessages.dir, 'rtl');
  assert.equal(error.mock.callCount(), 0);
});

test('a regional tag gives the copy of its language, as the Web Components read it', (t) => {
  const error = t.mock.method(console, 'error', () => undefined);
  const tags = { 'ar-EG': 'ar', 'AR-eg': 'ar', 'he-IL': 'he', 'fr_CA': 'fr', 'zh-TW': 'zh', 'en-US': 'en' } as const;
  for (const [tag, language] of Object.entries(tags)) {
    const copy = moduleCopyOf(tag as Locale);
    assert.equal(copy.locale, language, tag);
    assert.deepEqual(copy.moduleMessages, builtInModuleMessages[language], tag);
  }
  assert.equal(moduleCopyOf('ar-EG' as Locale).moduleMessages.dir, 'rtl');
  assert.equal(error.mock.callCount(), 0);
});

test('a null locale from JavaScript gives English and one console error, where it threw', (t) => {
  const error = t.mock.method(console, 'error', () => undefined);
  const copy = moduleCopyOf(null as unknown as Locale);
  assert.equal(copy.locale, 'en');
  assert.deepEqual(copy.moduleMessages, builtInModuleMessages.en);
  assert.equal(error.mock.callCount(), 1);
});

test('a code the modules do not ship gives English and a console error that names the codes', (t) => {
  const error = t.mock.method(console, 'error', () => undefined);
  const codes = ['xx', '', '__proto__', 'constructor'];
  for (const code of codes) {
    const copy = moduleCopyOf(code as Locale, { send: 'Go' });
    assert.equal(copy.locale, 'en', code);
    assert.deepEqual(copy.moduleMessages, { ...builtInModuleMessages.en, send: 'Go' }, code);
  }
  assert.equal(error.mock.callCount(), codes.length);
  assert.equal(error.mock.calls[0].arguments[0], 'AI Connect speaks en, fr, he, ar, zh, not xx.');
});
