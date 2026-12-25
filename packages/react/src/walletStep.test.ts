import assert from 'node:assert/strict';
import { test } from 'node:test';
import { builtInMessages } from './messages.ts';
import { linkTarget, namedWalletHost, walletStep } from './walletStep.ts';

const en = builtInMessages.en;
const APP_URL = 'https://tensorpass.app/open?url=https%3A%2F%2Fshop.example%2F';

test('a computer gets one install link for its browser, opened beside the site', () => {
  const step = walletStep({ kind: 'install', browser: 'firefox', url: 'https://tensorpass.app/wallet?browser=firefox' },
    en);
  assert.equal(step.title, en.installTitle);
  assert.equal(step.text, en.installText('Firefox'));
  assert.deepEqual(step.links.map(({ label, newTab, marks }) => [label, newTab, marks]), [
    ['Add to Firefox', true, true],
  ]);
  assert.deepEqual(linkTarget(step.links[0]), { target: '_blank', rel: 'noreferrer' });
  assert.equal(step.aside, undefined);
});

test('Safari on a Mac tells a visitor who already added the wallet to allow it from the toolbar', () => {
  const mac = walletStep({ kind: 'install', browser: 'safari', url: 'https://tensorpass.app/wallet?browser=safari' },
    en);
  assert.equal(mac.aside, en.safariAlreadyAdded);
});

test('Safari on an iPhone, whose toolbar shows no extension, sends that visitor to the Page Menu button', () => {
  const route = { kind: 'iphoneSafari', appUrl: 'https://tensorpass.app/wallet?browser=safari' } as const;
  assert.equal(walletStep(route, en).aside, 'Already added? Tap the Page Menu button in Safari\'s address bar, '
    + 'tap AI Wallet and choose Always Allow on Every Website.');
  for (const [locale, messages] of Object.entries(builtInMessages)) {
    const { aside } = walletStep(route, messages);
    assert.match(aside ?? '', /Safari.*AI Wallet/, locale);
    assert.notEqual(aside, messages.safariAlreadyAdded, locale);
  }
});

test('a site whose own messages have no line for the iPhone keeps its Safari line there', () => {
  const own = { ...en, phone: { ...en.phone, alreadyAdded: undefined }, safariAlreadyAdded: 'Allow the wallet.' };
  const step = walletStep({ kind: 'iphoneSafari', appUrl: 'https://tensorpass.app/wallet?browser=safari' }, own);
  assert.equal(step.aside, 'Allow the wallet.');
});

test('Safari on an iPhone gets the app, and another browser hands the page to Safari then to the app', () => {
  const safari = walletStep({ kind: 'iphoneSafari', appUrl: 'https://tensorpass.app/wallet?browser=safari' }, en);
  assert.deepEqual(safari.links.map(({ label, marks }) => [label, marks]), [['Get the TensorPass app', false]]);
  const other = walletStep({ kind: 'iphoneBrowser', safariUrl: 'x-safari-https://shop.example/', appUrl: APP_URL },
    en);
  assert.equal(other.title, 'Continue in Safari or in AI Wallet');
  assert.equal(other.aside, undefined);
  assert.deepEqual(other.links.map(({ label, href, newTab, secondary }) => [label, href, newTab, secondary]), [
    ['Open in Safari', 'x-safari-https://shop.example/', false, false],
    ['Open in AI Wallet', APP_URL, false, true],
  ]);
  assert.deepEqual(linkTarget(other.links[1]), {});
});

test('Safari\'s step on an iPad presenting as a Mac adds Open in AI Wallet, for Firefox, which looks the same', () => {
  const step = walletStep({
    kind: 'iphoneSafari', appUrl: 'https://tensorpass.app/wallet?browser=safari', appBrowserUrl: APP_URL,
  }, en);
  assert.equal(step.title, en.phone.appTitle);
  assert.equal(step.aside, en.safariAlreadyAdded);
  assert.deepEqual(step.links.map(({ label, href, newTab, secondary }) => [label, href, newTab, secondary]), [
    ['Get the TensorPass app', 'https://tensorpass.app/wallet?browser=safari', true, false],
    ['Open in AI Wallet', APP_URL, false, true],
  ]);
  assert.deepEqual(linkTarget(step.links[1]), {});
});

test('before iOS 17 another browser hands the page to the app alone', () => {
  const step = walletStep({ kind: 'iphoneBrowser', safariUrl: null, appUrl: APP_URL }, en);
  assert.equal(step.title, 'Continue in AI Wallet');
  assert.deepEqual(step.links.map(({ label }) => label), ['Open in AI Wallet']);
});

test('Chrome on Android gets Use TensorPass, a button that hands the page to the app, and no link', () => {
  const step = walletStep({ kind: 'androidApp' }, en);
  assert.equal(step.title, 'Use your AI on this phone');
  assert.equal(step.text, 'This site answers through the TensorPass app on this phone, with your AI accounts.');
  assert.equal(step.handOver, 'Use TensorPass');
  assert.deepEqual(step.links, []);
  assert.equal(step.aside, undefined);
  for (const [locale, messages] of Object.entries(builtInMessages)) {
    const worded = walletStep({ kind: 'androidApp' }, messages);
    assert.match(worded.text, /TensorPass/, locale);
    assert.match(worded.handOver ?? '', /TensorPass/, locale);
  }
});

test('after Block on the browser\'s prompt, Android\'s step tells how to allow the site, with no button', () => {
  const step = walletStep({ kind: 'androidApp' }, en, 'denied');
  assert.equal(step.title, 'Allow this site to reach the TensorPass app');
  assert.match(step.text, /Site controls, then Permissions, and allow Apps on device/);
  assert.equal(step.handOver, undefined);
  assert.deepEqual(step.links, []);
  for (const [locale, messages] of Object.entries(builtInMessages)) {
    const blocked = walletStep({ kind: 'androidApp' }, messages, 'denied');
    assert.match(blocked.title, /TensorPass/, locale);
    assert.match(blocked.text, /Chrome/, locale);
    assert.equal(blocked.handOver, undefined, locale);
  }
});

test('before the browser asked, Android\'s step keeps Use TensorPass and says to tap Allow', () => {
  const step = walletStep({ kind: 'androidApp' }, en, 'prompt');
  assert.equal(step.handOver, 'Use TensorPass');
  assert.equal(step.aside,
    'When the browser asks to let this site access other apps and services on this device, tap Allow.');
  assert.equal(walletStep({ kind: 'androidApp' }, en, 'granted').aside, undefined);
  for (const [locale, messages] of Object.entries(builtInMessages)) {
    assert.ok(walletStep({ kind: 'androidApp' }, messages, 'prompt').aside, locale);
  }
});

test('every language words the phone steps without naming an extension or a reload', () => {
  for (const [locale, messages] of Object.entries(builtInMessages)) {
    for (const [key, text] of Object.entries({ ...messages.phone, ...messages.android })) {
      assert.ok(text.length > 0, `${locale}.${key}`);
      assert.doesNotMatch(text, /extension|reload|recharg|תוסף|إضافة|扩展|\s[-–—]\s|--/i, `${locale}.${key}`);
    }
  }
});

test('the page names the wallet found, and before any the TensorPass app in an Android Chromium browser', () => {
  assert.equal(namedWalletHost('extension', { kind: 'androidApp' }), 'extension');
  assert.equal(namedWalletHost(null, { kind: 'androidApp' }), 'local');
  assert.equal(namedWalletHost(null, { kind: 'install', browser: 'chrome', url: 'https://tensorpass.app/wallet' }), null);
});
