// The return path and draft an Android hand over keeps for its landing page: how the starting page is read and
// checked for a same-origin return, and how SessionStore stores the draft beside the handed over session, adopts
// it once with the landing, and drops it when it is old or malformed.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { carriedDraftOf, DRAFT_MAX_BYTES } from '../handOverDraft.ts';
import { randomBytes, toBase64url } from './frameCipher.ts';
import { isSameDocument, returnPathOf, returnUrlOf } from './landing.ts';
import type { Landing } from './landing.ts';
import { SessionStore, SESSION_LIFETIME_MS } from './localSession.ts';
import { memoryStorage } from './playedApp.testing.ts';

const HOME = 'https://shop.example/';
const DEEP = 'https://shop.example/books?q=sea&lang=fr#top';
const LANDING = `${HOME}#tensorpass-bind=${toBase64url(randomBytes(16))}.${toBase64url(randomBytes(32))}`;
const STORAGE_KEY = 'tensorpass.localConnection';
const HANDED_KEY = 'tensorpass.localConnection.handed';
const DRAFT_KEY = 'tensorpass.localConnection.draft';

function landingFor(session: string): Landing {
  return { session, code: randomBytes(32) };
}

test('returnPathOf keeps a deep page of the site, with the landing fragment left out', () => {
  assert.equal(returnPathOf(DEEP), '/books?q=sea&lang=fr#top');
  assert.equal(returnPathOf('https://shop.example/books?q=sea#tensorpass-bind=abc.def'), '/books?q=sea');
  assert.equal(returnPathOf('https://shop.example/books#reviews'), '/books#reviews');
  assert.equal(returnPathOf('https://shop.example/?q=sea'), '/?q=sea');
  assert.equal(returnPathOf('http://shop.example/books'), '/books');
});

test('returnPathOf leaves out the home page and addresses that are not http pages of the site', () => {
  assert.equal(returnPathOf(HOME), undefined);
  assert.equal(returnPathOf(LANDING), undefined);
  for (const address of [
    'https://shop.example//evil.com', 'https://shop.example/\\evil.com', 'https://evil.com/',
    'javascript:alert(1)', 'file:///books', 'not an address',
  ]) {
    assert.equal(returnPathOf(address), undefined, address);
  }
});

test('returnUrlOf builds a same-origin return address and rejects loops and unsafe paths', () => {
  assert.equal(returnUrlOf('/books?q=sea&lang=fr#top', LANDING), DEEP);
  assert.equal(returnUrlOf('/books?q=sea', HOME), 'https://shop.example/books?q=sea');
  assert.equal(returnUrlOf('/books', 'https://shop.example/books'), null);
  assert.equal(returnUrlOf('/', HOME), null);
  assert.equal(returnUrlOf('/books', 'https://shop.example/books#reviews'), null);
  assert.equal(returnUrlOf('/books', 'https://other.example/'), 'https://other.example/books');
  assert.equal(returnUrlOf('/books', 'javascript:alert(1)'), null);
  assert.equal(returnUrlOf('/books', 'not an address'), null);
  for (const returnPath of [
    '//evil.com/books', '/\\evil.com', 'https://evil.com/books', 'javascript:alert(1)',
    '/books#tensorpass-bind=abc.def', null, 42, undefined, '',
  ]) {
    assert.equal(returnUrlOf(returnPath, LANDING), null, String(returnPath));
  }
});

test('returnUrlOf keeps a hash-only return path and isSameDocument marks it as the current page', () => {
  assert.equal(returnPathOf('https://shop.example/#/orders'), '/#/orders');
  assert.equal(returnPathOf('https://shop.example/#section'), '/#section');
  assert.equal(returnUrlOf('/#/orders', HOME), 'https://shop.example/#/orders');
  assert.equal(returnUrlOf('/#section', HOME), 'https://shop.example/#section');
  assert.equal(isSameDocument('https://shop.example/#/orders', HOME), true);
  assert.equal(isSameDocument('https://shop.example/#section', 'https://shop.example/#other'), true);
  assert.equal(isSameDocument('https://shop.example/orders', HOME), false);
  assert.equal(isSameDocument('https://other.example/#/orders', HOME), false);
  assert.equal(isSameDocument('https://shop.example/#/orders', 'not an address'), false);
});

test('carriedDraftOf trims the question, leaves out an empty one and one past the cap', () => {
  assert.equal(carriedDraftOf('  Where is my order? \n'), 'Where is my order?');
  assert.equal(carriedDraftOf('   '), null);
  const emoji = '🎉'.repeat(Math.floor(DRAFT_MAX_BYTES / 12));
  assert.equal(carriedDraftOf(emoji), emoji);
  assert.equal(carriedDraftOf(`${emoji}🎉`), null);
});

test('a hand over keeps the return path and draft in the site\'s storage, not in the tab\'s session', async () => {
  const storage = memoryStorage();
  const siteStorage = memoryStorage();
  const store = new SessionStore(storage, siteStorage);
  const session = await store.create(1_000, { returnPath: '/books?q=sea', draft: 'Where is my order?' });
  const stored = JSON.parse(storage.getItem(STORAGE_KEY)!) as Record<string, unknown>;
  assert.deepEqual(Object.keys(stored).sort(), ['alive', 'id', 'jwk', 'key']);
  const handed = JSON.parse(siteStorage.getItem(HANDED_KEY)!) as Record<string, Record<string, unknown>>;
  assert.deepEqual(Object.keys(handed), [session.id]);
  assert.deepEqual(
    [handed[session.id].returnPath, handed[session.id].draft, handed[session.id].alive],
    ['/books?q=sea', 'Where is my order?', 1_000],
  );
});

test('a second tap rewrites the handed over copy of a session the tab still awaits', async () => {
  const storage = memoryStorage();
  const siteStorage = memoryStorage();
  const store = new SessionStore(storage, siteStorage);
  const session = await store.create(1_000, { returnPath: '/books', draft: 'First' });
  store.refreshHanded(session.id, 2_000, { returnPath: '/orders?q=2', draft: 'Second' });
  const handed = JSON.parse(siteStorage.getItem(HANDED_KEY)!) as Record<string, Record<string, unknown>>;
  assert.deepEqual(
    [handed[session.id].returnPath, handed[session.id].draft, handed[session.id].alive],
    ['/orders?q=2', 'Second', 2_000],
  );
  const stored = JSON.parse(storage.getItem(STORAGE_KEY)!) as Record<string, unknown>;
  assert.deepEqual([stored.alive, stored.returnPath, stored.draft], [1_000, undefined, undefined]);
  store.refreshHanded('other', 3_000, { draft: 'Third' });
  const after = JSON.parse(siteStorage.getItem(HANDED_KEY)!) as Record<string, Record<string, unknown>>;
  assert.deepEqual(Object.keys(after), [session.id]);
});

test('a landing adopts the session with its return path and draft once, and the draft is taken once', async () => {
  const storage = memoryStorage();
  const siteStorage = memoryStorage();
  const store = new SessionStore(storage, siteStorage);
  const session = await store.create(1_000, { returnPath: '/books', draft: '  Where is my order?  ' });
  const landing = landingFor(session.id);
  assert.deepEqual(store.adopt(landing, 2_000), { returnPath: '/books', draft: 'Where is my order?' });
  assert.equal(siteStorage.getItem(HANDED_KEY), null);
  const stored = JSON.parse(storage.getItem(STORAGE_KEY)!) as Record<string, unknown>;
  assert.deepEqual(Object.keys(stored).sort(), ['alive', 'code', 'id', 'jwk', 'key']);
  assert.equal(stored.code, toBase64url(landing.code));
  assert.equal(stored.alive, 2_000);
  assert.deepEqual(JSON.parse(storage.getItem(DRAFT_KEY)!), { text: 'Where is my order?', at: 2_000 });
  assert.equal(store.takeDraft(2_000), 'Where is my order?');
  assert.equal(storage.getItem(DRAFT_KEY), null);
  assert.equal(store.takeDraft(2_000), null);
  assert.equal(store.adopt(landing, 2_000), null);
});

test('a draft past the cap restores nothing and a stored one past it drops when taken', async () => {
  const storage = memoryStorage();
  const siteStorage = memoryStorage();
  const store = new SessionStore(storage, siteStorage);
  const session = await store.create(1_000, { returnPath: '/books', draft: 'a'.repeat(DRAFT_MAX_BYTES + 1) });
  assert.deepEqual(store.adopt(landingFor(session.id), 2_000), { returnPath: '/books' });
  assert.equal(storage.getItem(DRAFT_KEY), null);
  assert.equal(store.takeDraft(2_000), null);

  storage.setItem(DRAFT_KEY, JSON.stringify({ text: 'a'.repeat(DRAFT_MAX_BYTES + 1), at: 2_000 }));
  assert.equal(store.takeDraft(2_000), null);
  assert.equal(storage.getItem(DRAFT_KEY), null);

  storage.setItem(DRAFT_KEY, 'not json');
  assert.equal(store.takeDraft(2_000), null);
  assert.equal(storage.getItem(DRAFT_KEY), null);

  const other = await store.create(1_000, { returnPath: '/orders', draft: 'Hi' });
  const handed = JSON.parse(siteStorage.getItem(HANDED_KEY)!) as Record<string, Record<string, unknown>>;
  handed[other.id].draft = 42;
  handed[other.id].returnPath = null;
  siteStorage.setItem(HANDED_KEY, JSON.stringify(handed));
  assert.deepEqual(store.adopt(landingFor(other.id), 2_000), {});
  assert.equal(storage.getItem(DRAFT_KEY), null);
});

test('a hand over older than 5 minutes is pruned with its return path and draft', async () => {
  for (const [elapsed, kept] of [[SESSION_LIFETIME_MS, true], [SESSION_LIFETIME_MS + 1, false]] as const) {
    const siteStorage = memoryStorage();
    const store = new SessionStore(memoryStorage(), siteStorage);
    const session = await store.create(1_000, { returnPath: '/books', draft: 'Where is my order?' });
    const landingStorage = memoryStorage();
    const landingStore = new SessionStore(landingStorage, siteStorage);
    const context = landingStore.adopt(landingFor(session.id), 1_000 + elapsed);
    if (kept) {
      assert.deepEqual(context, { returnPath: '/books', draft: 'Where is my order?' });
      assert.notEqual(landingStorage.getItem(STORAGE_KEY), null);
      assert.deepEqual(JSON.parse(landingStorage.getItem(DRAFT_KEY)!), {
        text: 'Where is my order?', at: 1_000 + elapsed,
      });
    } else {
      assert.equal(context, null);
      assert.equal(landingStorage.getItem(STORAGE_KEY), null);
      assert.equal(landingStorage.getItem(DRAFT_KEY), null);
      assert.equal(landingStore.takeDraft(1_000 + elapsed), null);
    }
  }
});

test('a restored draft past 5 minutes in the tab\'s storage is dropped without being returned', () => {
  for (const [elapsed, kept] of [[SESSION_LIFETIME_MS, true], [SESSION_LIFETIME_MS + 1, false]] as const) {
    const storage = memoryStorage();
    const store = new SessionStore(storage, memoryStorage());
    storage.setItem(DRAFT_KEY, JSON.stringify({ text: 'Where is my order?', at: 1_000 }));
    assert.equal(store.takeDraft(1_000 + elapsed), kept ? 'Where is my order?' : null);
    assert.equal(storage.getItem(DRAFT_KEY), null);
  }
});

test('pruning the handed over copies drops expired entries from the site\'s storage', async () => {
  const siteStorage = memoryStorage();
  const store = new SessionStore(memoryStorage(), siteStorage);
  const old = await store.create(1_000, { returnPath: '/books', draft: 'Old' });
  const fresh = await store.create(1_000 + SESSION_LIFETIME_MS, { returnPath: '/orders', draft: 'Fresh' });
  store.pruneHanded(1_001 + SESSION_LIFETIME_MS);
  const handed = JSON.parse(siteStorage.getItem(HANDED_KEY)!) as Record<string, Record<string, unknown>>;
  assert.deepEqual(Object.keys(handed), [fresh.id]);
  assert.equal(old.id in handed, false);
  assert.deepEqual(
    [handed[fresh.id].returnPath, handed[fresh.id].draft],
    ['/orders', 'Fresh'],
  );
  store.pruneHanded(1_001 + 2 * SESSION_LIFETIME_MS);
  assert.equal(siteStorage.getItem(HANDED_KEY), null);
  store.pruneHanded(1_001 + 2 * SESSION_LIFETIME_MS);
  assert.equal(siteStorage.getItem(HANDED_KEY), null);
});

test('a browser without the site\'s storage keeps no handed over copy and adopts nothing', async () => {
  const storage = memoryStorage();
  const store = new SessionStore(storage, null);
  const session = await store.create(1_000, { returnPath: '/books', draft: 'Hi' });
  assert.notEqual(storage.getItem(STORAGE_KEY), null);
  assert.equal(store.adopt(landingFor(session.id), 2_000), null);
  assert.equal(storage.getItem(DRAFT_KEY), null);
  assert.equal(store.takeDraft(2_000), null);
  store.pruneHanded(2_000);
  store.refreshHanded(session.id, 1_500, { returnPath: '/orders', draft: 'Later' });
  assert.notEqual(storage.getItem(STORAGE_KEY), null);
});
