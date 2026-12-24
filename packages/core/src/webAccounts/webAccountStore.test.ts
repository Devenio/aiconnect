import assert from 'node:assert/strict';
import { test } from 'node:test';
import { WEB_ACCOUNT_KEY, WEB_CHOICE_KEY, WebAccountStore } from './webAccountStore.ts';
import type { KeyValueStorage } from './webAccountStore.ts';

function mapStorage(): KeyValueStorage & { values: Map<string, string> } {
  const values = new Map<string, string>();
  return {
    values,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => void values.set(key, value),
    removeItem: (key) => void values.delete(key),
  };
}

const PLAN = { account: 'tensorpass', accessToken: 'tpp-1', refreshToken: 'tpr-1', expiresAt: 5 } as const;

test('a credential is kept under one key of the site\'s storage and removed at sign out', () => {
  const storage = mapStorage();
  const store = new WebAccountStore(storage);
  store.save({ account: 'openrouter', key: 'sk-or-1' });
  assert.deepEqual(JSON.parse(storage.values.get(WEB_ACCOUNT_KEY)!),
    { account: 'openrouter', key: 'sk-or-1', signInId: store.signInId() });
  assert.deepEqual(new WebAccountStore(storage).read(), { account: 'openrouter', key: 'sk-or-1' });
  store.save(PLAN);
  assert.deepEqual(store.read(), PLAN);
  store.forget();
  assert.equal(store.read(), null);
  assert.equal(storage.values.size, 0);
});

test('a stored value of another shape, or one another tab removed, reads as no account', () => {
  const storage = mapStorage();
  const store = new WebAccountStore(storage);
  storage.values.set(WEB_ACCOUNT_KEY, '{"account":"openrouter"}');
  assert.equal(store.read(), null);
  storage.values.set(WEB_ACCOUNT_KEY, 'not json');
  assert.equal(store.read(), null);
  store.save(PLAN);
  storage.values.delete(WEB_ACCOUNT_KEY);
  assert.equal(store.read(), null);
});

test('a browser that refuses storage keeps the credential for the page alone', () => {
  const refusing: KeyValueStorage = {
    getItem: () => null,
    setItem: () => {
      throw new Error('QuotaExceededError');
    },
    removeItem: () => undefined,
  };
  const store = new WebAccountStore(refusing);
  store.save({ account: 'openrouter', key: 'sk-or-2' });
  assert.deepEqual(store.read(), { account: 'openrouter', key: 'sk-or-2' });
  store.forget();
  assert.equal(store.read(), null);
  const none = new WebAccountStore(null);
  none.save(PLAN);
  assert.deepEqual(none.read(), PLAN);
});

test('a refused credential is forgotten only while it is the one stored', () => {
  const store = new WebAccountStore(mapStorage());
  store.save({ account: 'openrouter', key: 'sk-or-1' });
  store.forgetRefused(PLAN);
  assert.deepEqual(store.read(), { account: 'openrouter', key: 'sk-or-1' });
  store.save({ ...PLAN, accessToken: 'tpp-2', expiresAt: 9 });
  store.forgetRefused(PLAN);
  assert.equal(store.read(), null);
});

test('the choice of the web account over the wallet is kept for the site, and a sign out forgets it', () => {
  const storage = mapStorage();
  const store = new WebAccountStore(storage);
  store.save({ account: 'openrouter', key: 'sk-or-1' });
  assert.equal(store.chosen(), false);
  store.choose(true);
  assert.equal(storage.values.get(WEB_CHOICE_KEY), 'web');
  assert.equal(new WebAccountStore(storage).chosen(), true);
  store.choose(false);
  assert.equal(storage.values.has(WEB_CHOICE_KEY), false);
  store.choose(true);
  store.forget();
  assert.equal(store.chosen(), false);
  assert.equal(storage.values.size, 0);
});

test('each sign in stores its credential under an id of its own, which a renewal keeps and a sign out ends', () => {
  const storage = mapStorage();
  const store = new WebAccountStore(storage);
  assert.equal(store.signInId(), null);
  store.save(PLAN);
  const first = store.signInId();
  assert.match(first ?? '', /^[\w-]{22}$/);
  assert.equal(new WebAccountStore(storage).signInId(), first, 'every tab reads the same id');
  store.renew({ ...PLAN, accessToken: 'tpp-2', refreshToken: 'tpr-2', expiresAt: 9 });
  assert.equal(store.signInId(), first, 'a renewal goes on with the same sign in');
  assert.equal(store.read()?.account === 'tensorpass' && store.read()?.refreshToken, 'tpr-2');
  store.forget();
  assert.equal(store.signInId(), null);
  store.save(PLAN);
  assert.notEqual(store.signInId(), first, 'the next sign in, even with the same credential, is another one');
});

test('a credential stored before sign ins had an id gets one, written back so every later read gives it', () => {
  const storage = mapStorage();
  storage.values.set(WEB_ACCOUNT_KEY, '{"account":"openrouter","key":"sk-or-1"}');
  const store = new WebAccountStore(storage);
  const given = store.signInId();
  assert.match(given ?? '', /^[\w-]{22}$/);
  assert.equal((JSON.parse(storage.values.get(WEB_ACCOUNT_KEY)!) as { signInId: string }).signInId, given);
  assert.equal(new WebAccountStore(storage).signInId(), given);
  assert.deepEqual(store.read(), { account: 'openrouter', key: 'sk-or-1' });
});

test('a browser that refuses storage keeps the sign in\'s id with the credential, for the page alone', () => {
  const store = new WebAccountStore(null);
  store.save({ account: 'openrouter', key: 'sk-or-2' });
  const first = store.signInId();
  assert.equal(store.signInId(), first);
  store.save({ account: 'openrouter', key: 'sk-or-3' });
  assert.notEqual(store.signInId(), first);
});

// A storage with no room left keeps what it holds, which another tab still changes, and refuses every write. On main
// at e699fdb, 24 December 2026, the first refused write left the page reading its own copy of the credential, so a
// sign out in another tab did not end the sign in on this page.
function fill(storage: KeyValueStorage): void {
  storage.setItem = () => {
    throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
  };
}

test('a full storage that refuses the id of a credential 0.1.26 stored still shows a sign out in another tab', () => {
  const storage = mapStorage();
  storage.values.set(WEB_ACCOUNT_KEY, '{"account":"openrouter","key":"sk-or-1"}');
  fill(storage);
  const store = new WebAccountStore(storage);
  const given = store.signInId();
  assert.match(given ?? '', /^[\w-]{22}$/);
  assert.equal(store.signInId(), given, 'the page keeps the id the storage refused');
  assert.deepEqual(store.read(), { account: 'openrouter', key: 'sk-or-1' });
  storage.values.delete(WEB_ACCOUNT_KEY);
  assert.equal(store.read(), null);
  assert.equal(store.signInId(), null);
});

test('a TensorPass renewal a full storage refuses goes on in the page until another tab changes the storage', () => {
  const storage = mapStorage();
  const store = new WebAccountStore(storage);
  store.save(PLAN);
  const first = store.signInId();
  fill(storage);
  store.renew({ ...PLAN, accessToken: 'tpp-2', refreshToken: 'tpr-2', expiresAt: 9 });
  assert.equal(store.read()?.account === 'tensorpass' && store.read()?.accessToken, 'tpp-2');
  assert.equal(store.signInId(), first, 'the renewal goes on with the same sign in');
  storage.values.set(WEB_ACCOUNT_KEY, JSON.stringify({ account: 'openrouter', key: 'sk-or-9', signInId: 'other' }));
  assert.deepEqual(store.read(), { account: 'openrouter', key: 'sk-or-9' }, 'the sign in of another tab replaces it');
  assert.equal(store.signInId(), 'other');
});
