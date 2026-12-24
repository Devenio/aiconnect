// The GitHub calls the repository's workflow scripts share: the REST and GraphQL client, whether a person holds the
// repository, and whether an issue or a pull request already carries a comment a workflow posted with a marker. Every
// call goes through the token the workflow gives.

// GitHub's author_association values of the people who hold the repository: its owner, a member of the organization
// that owns it, and a collaborator invited to it.
const MAINTAINER_ASSOCIATIONS = new Set(['OWNER', 'MEMBER', 'COLLABORATOR']);

export function isMaintainerAssociation(association) {
  return MAINTAINER_ASSOCIATIONS.has(association);
}

const API = process.env.GITHUB_API_URL ?? 'https://api.github.com';
const GRAPHQL_API = process.env.GITHUB_GRAPHQL_URL ?? `${API}/graphql`;
const PAGE_SIZE = 100;

export function gitHubClient({ token, repository }) {
  async function request(method, url, body) {
    const response = await fetch(url, {
      method,
      headers: {
        accept: 'application/vnd.github+json',
        authorization: `Bearer ${token}`,
        'x-github-api-version': '2022-11-28',
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!response.ok) {
      const error = new Error(`${method} ${url} answered ${response.status}: ${await response.text()}`);
      error.status = response.status;
      throw error;
    }
    return response.status === 204 ? null : response.json();
  }

  function call(method, path, body) {
    return request(method, `${API}/repos/${repository}${path}`, body);
  }

  // A GraphQL query, which answers 200 with an errors array when the query fails.
  async function graphql(query, variables) {
    const { data, errors } = await request('POST', GRAPHQL_API, { query, variables });
    if (errors?.length) {
      throw new Error(`GraphQL answered: ${JSON.stringify(errors)}`);
    }
    return data;
  }

  async function all(path) {
    const items = [];
    for (let page = 1; ; page += 1) {
      const separator = path.includes('?') ? '&' : '?';
      const batch = await call('GET', `${path}${separator}per_page=${PAGE_SIZE}&page=${page}`);
      items.push(...batch);
      if (batch.length < PAGE_SIZE) {
        return items;
      }
    }
  }

  return { call, all, graphql };
}

// A maintainer by author_association, or by write, maintain or admin access read from the collaborator permission,
// since author_association says CONTRIBUTOR for an organization member whose membership is private.
export async function isMaintainer(client, { login, association }) {
  if (isMaintainerAssociation(association)) {
    return true;
  }
  const { permission } = await client.call('GET', `/collaborators/${encodeURIComponent(login)}/permission`);
  return ['admin', 'maintain', 'write'].includes(permission);
}

// The author of every comment a workflow posts with the GITHUB_TOKEN of its run. Each workflow that looks for its
// marker (peer-review.yml, issue-invite.yml, issue-claims.yml, guard-proof.yml and model-disclosure.yml) posts with
// that token alone.
export const WORKFLOW_LOGIN = 'github-actions[bot]';

// The first comment of an issue or a pull request that a workflow posted with the marker, or undefined. A comment by
// anyone else that holds the marker, pasted or copied, is ignored: the workflow never edits or deletes it, and it never
// stands in for the workflow's own comment.
export async function commentWith(client, number, marker) {
  const comments = await client.all(`/issues/${number}/comments`);
  return comments.find((comment) => comment.user?.login === WORKFLOW_LOGIN && (comment.body ?? '').includes(marker));
}

export async function hasCommentWith(client, number, marker) {
  return (await commentWith(client, number, marker)) !== undefined;
}
