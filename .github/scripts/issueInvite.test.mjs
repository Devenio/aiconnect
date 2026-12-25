// The invitation to fix an issue: when it is due and which timeline events count as a pull request taking it on.

import assert from 'node:assert/strict';
import test from 'node:test';
import {
  INVITE_AFTER_MS, INVITE_MARKER, invitationText, invitable, inviteDue, isPullRequestReference, partOf, WALLET_PART,
} from './issueInvite.mjs';

const OPENED = '2026-12-14T10:00:00Z';
const LATER = Date.parse(OPENED) + INVITE_AFTER_MS;

function due(overrides) {
  const issue = { createdAt: OPENED, now: LATER, maintainer: false, hasPullRequest: false, invited: false };
  return inviteDue({ ...issue, ...overrides });
}

test('a contributor\'s issue with no pull request is invited three hours after it was opened, once', () => {
  assert.equal(due({}), true);
  assert.equal(due({ now: LATER - 1 }), false);
  assert.equal(due({ invited: true }), false);
});

test('an issue a pull request took on, or a maintainer\'s issue, gets no invitation', () => {
  assert.equal(due({ hasPullRequest: true }), false);
  assert.equal(due({ maintainer: true }), false);
});

test('only a cross reference from a pull request counts as one taking the issue on', () => {
  assert.equal(isPullRequestReference({ event: 'cross-referenced', source: { issue: { pull_request: {} } } }), true);
  assert.equal(isPullRequestReference({ event: 'cross-referenced', source: { issue: {} } }), false);
  assert.equal(isPullRequestReference({ event: 'labeled' }), false);
});

test('the invitation carries its marker, asks for a real upgrade and links the rule', () => {
  const text = invitationText('https://github.com/tensorpass/aiconnect/blob/main/CONTRIBUTING.md');
  assert.ok(text.startsWith(INVITE_MARKER));
  assert.match(text, /We close a pull request opened for its own sake/);
  assert.match(text, /CONTRIBUTING\.md#a-real-upgrade$/);
});

test('a feature request and an issue about AI Wallet get no invitation, a bug report and a guard report do', () => {
  const form = (part) => `### Part\n\n${part}\n\n### Version and commit\n\n0.1.23`;
  assert.equal(partOf(form('The demo (apps/demo)')), 'The demo (apps/demo)');
  assert.equal(invitable({ labels: ['bug'], body: form('@tensorpass/aiconnect') }), true);
  assert.equal(invitable({ labels: ['guards'], body: 'A leak with its trace.' }), true);
  assert.equal(invitable({ labels: ['enhancement'], body: '' }), false);
  assert.equal(invitable({ labels: ['bug', 'wallet'], body: form('The demo (apps/demo)') }), false);
  assert.equal(invitable({ labels: ['bug'], body: form(WALLET_PART) }), false);
});
