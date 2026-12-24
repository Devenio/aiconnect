// These tests cover SignInStarts (signInStarts.ts), which tells the question and the free answer that wait for the
// visitor's AI the sign ins they go on with. On main at e699fdb, 24 December 2026, the waiting question and the waiting
// free answer went on with any web account that connected the page, as the next visitor's sign in that a page given
// back by Back found.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ConnectionState, ProviderSession } from '@tensorpass/aiconnect';
import { SignInStarts } from './signInStarts.ts';

const session = { providerId: 'openrouter', model: 'm', chat: async () => ({}) } as unknown as ProviderSession;
const checking: ConnectionState = { status: 'checking' };
const noWallet: ConnectionState = { status: 'noWallet' };
const signingIn: ConnectionState = { status: 'signingIn', account: 'openrouter' };
const wallet: ConnectionState = { status: 'connected', providerName: 'Claude', session };
const signedIn = (signInId: string): ConnectionState => (
  { status: 'connected', providerName: 'OpenRouter', session, account: 'openrouter', signInId });

test('a sign in the module saw start goes on, for each listener that reads it', () => {
  const starts = new SignInStarts();
  starts.see(noWallet);
  starts.see(signingIn);
  const state = signedIn('a');
  assert.equal(starts.unseen(state), false);
  assert.equal(starts.unseen(state), false);
  assert.equal(starts.unseen(signedIn('a')), false);
});

test('a sign in goes on when the page lost the focus to the provider\'s page and showed the wallet missing', () => {
  const starts = new SignInStarts();
  starts.see(noWallet);
  starts.see(signingIn);
  starts.see(noWallet);
  assert.equal(starts.unseen(signedIn('a')), false);
});

test('the sign in the page loaded with goes on', () => {
  const starts = new SignInStarts();
  starts.see(checking);
  assert.equal(starts.unseen(signedIn('a')), false);
});

test('a sign in of another tab, or one made while the page was hidden, is one the module did not see start', () => {
  const elsewhere = new SignInStarts();
  elsewhere.see(noWallet);
  assert.equal(elsewhere.unseen(signedIn('b')), true);

  const backAgain = new SignInStarts();
  backAgain.see(noWallet);
  backAgain.see(signingIn);
  backAgain.hide();
  backAgain.see(noWallet);
  assert.equal(backAgain.unseen(signedIn('b')), true, 'a sign in started before the page left ended with it');

  const shownAgain = new SignInStarts();
  shownAgain.see(noWallet);
  shownAgain.hide();
  assert.equal(shownAgain.unseen(signedIn('b')), true);
});

test('after the sign in the module saw, the next sign in it did not see start is told apart', () => {
  const starts = new SignInStarts();
  starts.see(signingIn);
  assert.equal(starts.unseen(signedIn('a')), false);
  starts.see(noWallet);
  assert.equal(starts.unseen(signedIn('b')), true);
});

test('the wallet and TensorPass\'s free answers are no sign in to drop', () => {
  const starts = new SignInStarts();
  starts.see(noWallet);
  assert.equal(starts.unseen(wallet), false);
  assert.equal(starts.unseen({ ...wallet, otherSource: 'openrouter' }), false);
  assert.equal(starts.unseen(noWallet), false);
});
