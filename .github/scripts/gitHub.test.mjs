// The comment lookup the workflows share: it finds the comment a workflow posted with a marker, and ignores a comment
// by anyone else that holds the same marker.

import assert from 'node:assert/strict';
import test from 'node:test';
import { commentWith, hasCommentWith, WORKFLOW_LOGIN } from './gitHub.mjs';

const MARKER = '<!-- model-disclosure -->';

// A client whose comments list answers the given comments and records the paths it was asked for.
function clientWith(comments) {
  const paths = [];
  return {
    paths,
    all: async (path) => {
      paths.push(path);
      return comments;
    },
  };
}

function byWorkflow(id, body) {
  return { id, body, user: { login: WORKFLOW_LOGIN, type: 'Bot' } };
}

function byPerson(id, login, body) {
  return { id, body, user: { login, type: 'User' } };
}

test('the lookup finds the first comment a workflow posted with the marker', async () => {
  const client = clientWith([
    byPerson(1, 'ana', 'Thanks for the fix.'),
    byWorkflow(2, `${MARKER}\nThe rule.`),
    byWorkflow(3, `${MARKER}\nThe rule again.`),
  ]);
  assert.equal(WORKFLOW_LOGIN, 'github-actions[bot]');
  assert.equal((await commentWith(client, 7, MARKER)).id, 2);
  assert.deepEqual(client.paths, ['/issues/7/comments']);
});

test('a contributor\'s comment that holds the marker is ignored, before and after the workflow\'s own', async () => {
  const pasted = byPerson(1, 'contributor', `${MARKER}\nI pasted the marker.`);
  assert.equal(await commentWith(clientWith([pasted]), 7, MARKER), undefined);
  assert.equal(await hasCommentWith(clientWith([pasted]), 7, MARKER), false);
  const both = clientWith([pasted, byWorkflow(2, MARKER), byPerson(3, 'contributor', MARKER)]);
  assert.equal((await commentWith(both, 7, MARKER)).id, 2);
  assert.equal(await hasCommentWith(both, 7, MARKER), true);
});

test('a comment of another app, without the marker, without a body or without an author is ignored', async () => {
  const comments = [
    { id: 1, body: MARKER, user: { login: 'other-app[bot]', type: 'Bot' } },
    byWorkflow(2, 'Another notice.'),
    byWorkflow(3, null),
    { id: 4, body: MARKER, user: null },
    { id: 5, body: MARKER },
  ];
  assert.equal(await commentWith(clientWith(comments), 7, MARKER), undefined);
});
