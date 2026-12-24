// The step of the Model disclosure check: the job models of guard-proof.yml runs it for a pull request, and
// model-disclosure.yml for an issue. It reads the pull request or the issue from the event file GitHub writes for the
// run, and its author's permission through the API, and never reads or runs the code of a pull request. When the body
// fails the rule of modelDisclosure.mjs, the step posts one comment with the marker, or updates the one it posted on
// an earlier run, and fails the job. Once the body passes, it deletes that comment.
// Environment: GITHUB_TOKEN, GITHUB_REPOSITORY, GITHUB_EVENT_PATH.

import { readFile } from 'node:fs/promises';
import { commentWith, gitHubClient, isMaintainer } from './gitHub.mjs';
import { DISCLOSURE_MARKER, disclosureComment, disclosureOf, RULE_MERGED_AT } from './modelDisclosure.mjs';

// A workflow command reads its message up to the end of the line, so the message escapes %, CR and LF as GitHub's
// documentation of workflow commands asks.
function commandMessage(text) {
  return text.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
}

// The reason the author is exempt, or null. A maintainer is exempt. So is a GitHub App, such as a coding agent, which
// only a maintainer can install on the repository and whose login has no collaborator permission to read.
async function exemption(client, item) {
  if (item.user.type === 'Bot') {
    return `the app ${item.user.login}`;
  }
  const maintainer = await isMaintainer(client, { login: item.user.login, association: item.author_association });
  return maintainer ? `${item.user.login}, a maintainer` : null;
}

// Posts the comment, or updates the one an earlier run posted, and fails the job.
async function refuse(client, { item, kind, missing, existing, contributingUrl }) {
  const body = disclosureComment({ kind, missing, contributingUrl });
  if (!existing) {
    await client.call('POST', `/issues/${item.number}/comments`, { body });
    console.log(`#${item.number}: comment posted.`);
  } else if (existing.body !== body) {
    await client.call('PATCH', `/issues/comments/${existing.id}`, { body });
    console.log(`#${item.number}: comment updated.`);
  }
  console.log(`::error::${commandMessage(missing)}`);
  process.exitCode = 1;
}

async function check(client, { item, kind, contributingUrl }) {
  const verdict = disclosureOf({ kind, body: item.body, createdAt: item.created_at });
  if (verdict.predatesRule) {
    console.log(`#${item.number} was created at ${item.created_at}, before the rule merged at ${RULE_MERGED_AT}.`);
    console.log('The check skips it.');
    return;
  }
  const exempt = await exemption(client, item);
  if (exempt) {
    console.log(`#${item.number} is by ${exempt}, whom the rule exempts.`);
    return;
  }
  const existing = await commentWith(client, item.number, DISCLOSURE_MARKER);
  if (!verdict.ok) {
    await refuse(client, { item, kind, missing: verdict.missing, existing, contributingUrl });
    return;
  }
  if (existing) {
    await client.call('DELETE', `/issues/comments/${existing.id}`);
    console.log(`#${item.number}: comment deleted.`);
  }
  console.log(`#${item.number} names its AI models.`);
}

const env = process.env;
const event = JSON.parse(await readFile(env.GITHUB_EVENT_PATH, 'utf8'));
const repository = event.repository;
await check(gitHubClient({ token: env.GITHUB_TOKEN, repository: env.GITHUB_REPOSITORY }), {
  item: event.pull_request ?? event.issue,
  kind: event.pull_request ? 'pull request' : 'issue',
  contributingUrl: `${repository.html_url}/blob/${repository.default_branch}/CONTRIBUTING.md`,
});
