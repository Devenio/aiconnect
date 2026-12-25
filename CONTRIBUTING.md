# Contributing to AI Connect

## How a pull request gets considered

A pull request from someone outside the maintainers goes through these steps before it is merged or closed.

1. Two people other than its author review its latest commit, each with a GitHub review submitted with the "Approve" button or with a comment on the pull request that starts with the heading of their review. Anyone may review, including friends, and a reviewer may ask a coding agent to study the change with them.
2. One of the two writes the technical review: they ran the tests, looked for regressions and say what they tested.
3. The other writes the direction review: they say why merging the pull request matters for where the SDK and the apps are going, name the rule of the [direction of the project](#direction-of-the-project) it follows and give their arguments. One person cannot write both reviews.
4. Both reviews follow the [review template](.github/REVIEW_TEMPLATE.md). A new commit makes the earlier reviews stale, so the two reviewers review the new commit again. A comment counts for the latest commit pushed before it was posted. The check `Peer review` adds the label `peer-approved` once the two reviews are on the latest commit. It reads a comment as soon as it is posted and a GitHub review within about 15 minutes.
5. A maintainer then reviews the pull request and decides. A pull request without the two reviews on its latest commit is not considered.
6. A bug report or a guard report that no pull request has named three hours after it was opened gets one comment inviting a pull request that fixes it, with this rule and what makes [a real upgrade](#a-real-upgrade). A feature request gets none, since it waits for a maintainer's decision, and neither does an issue about AI Wallet, whose code is not public.

The maintainers are the people who hold the repository: its owner, the members of the TensorPass organization and its collaborators. Their pull requests skip the two peer reviews, and their reviews do not count toward the two.

## A real upgrade

We merge a pull request when it makes AI Connect better for the people who use it. Check these three points before you write one, and answer them in its description:

1. A visitor or a site meets the problem in ordinary use. Say who meets it, where, and how often.
2. You saw the problem yourself in a real browser or a real app, and you show it with the steps, a screenshot or a recording.
3. The change is small for what it brings. Count the code, the tests, the texts in five languages and the bytes every visitor downloads.

We close a pull request opened for its own sake, even when its code is right. Such pull requests handle a value that no SDK, app or site sends, reword a text that already says it, add an option or an example no site asked for, or answer an issue their author opened a minute earlier with no person who met the problem.

## Direction of the project

The direction review says why merging the pull request matters for the project, names one of these rules and shows that the pull request follows it. A pull request that breaks one is reworked or closed.

1. Normal behaviour needs no option. Before you add an option, ask whether anyone would turn it off. A chat keeps its conversation from page to page with no option to turn on (#365), and a prop added to serve one integration was removed (#366).
2. A rare case gets no new public API. A new required key in an object every site passes breaks those sites, so an existing message carries the information instead (#369). A new field of a hook is accepted when it replaces an older field.
3. Fix a bug where it starts. Extra tool calls come from AI Wallet's transports, so the fix belongs in the wallet, and the SDK passes the option through to it (#368).
4. Accept what an app may legitimately send. A request field that does not change what the app gets back, such as a sampling, reasoning or safety setting, is accepted and ignored, since the visitor picks the model and its effort in AI Wallet (#377). A 400 answer stays for a field that changes the answer or needs stored state, such as logprobs, audio or a stored prompt.
5. A guard changes only for a leak a real model produced, with the trace of that run, as [Change a guard](#change-a-guard) says. The model handles the other attacks, and the site's instructions to the model answer them before a guard rule does.
6. A roadmap step, an issue with the label `roadmap`, follows the design of the step exactly and stays within that one step. Its review checks it line by line against the roadmap issue and its parent. A step that touches the guards, the tool approval gate or a second factor also gets a security review from the maintainers before it merges.

## About this page

AI Connect is the SDK of TensorPass (https://tensorpass.app). The rest of this page tells you how to set the repository up, where each part lives, which rules the code follows and how a pull request is checked.

## Updates from Ilan

Ilan posts personal updates for everyone who contributes here in [Updates from Ilan](https://github.com/tensorpass/aiconnect/discussions/742). Click Subscribe on that page to get each one. Only the maintainers comment there, so each notification from that discussion is an update. To answer one, open a discussion in the General category with a link to the update.

## What you can contribute to

The Apache License 2.0 in `LICENSE` covers the whole repository: `packages/`, `apps/demo`, `examples/`, `integrations/` and the folders in the table under [Layout](#layout). Pull requests are welcome there.

The docs at https://tensorpass.app/docs live with the website, which is not in this repository. For a correction to the docs, open an issue that names the page and the sentence.

AI Wallet, the extension, is proprietary software in its own repository. A change to the SDK that the wallet depends on is tested against the wallet by the maintainers.

The connectors, the AI providers the wallet holds, are part of the wallet's code, so this repository has none. To propose a provider, use the form at https://tensorpass.app/connectors/propose: the team reads the provider's documentation, answers within one working day and writes the connector.

## Pick an issue

The roadmap board at https://github.com/orgs/tensorpass/projects/1 lists the work open to contributors. Its column Ready holds the issues you can start now, Blocked the steps that wait for an earlier step, and Ideas the proposals that wait for a maintainer's decision.

The labels say what an issue needs:

1. `good first issue`: a small change in one place, to start in the repository.
2. `help wanted`: the maintainers welcome a pull request for it.
3. `accepted`: a maintainer accepted the feature, so it can be built.
4. `roadmap`: a step of a roadmap issue, built exactly as that issue describes, as rule 6 of the [direction of the project](#direction-of-the-project) says.

Claim the issue before you build it, and build on the work already there:

1. Look at the issue's assignees and at the pull requests its Development box lists. When an open pull request answers the issue, build on it: review it, suggest changes in your review, or open a pull request to its branch.
2. When nobody holds the issue, comment `/claim` on it. The issue is assigned to you for 7 days, and one person holds 2 issues at most. Open a pull request that links the issue with `Fixes #number` within those 7 days; a draft pull request counts. With no pull request after 7 days, the claim is released for the next person. A comment `/unclaim` gives the issue back sooner.
3. A feature request can be claimed once it carries the label `accepted`. An issue about AI Wallet cannot be claimed, since the wallet's code is not public.
4. A pull request for an issue that an earlier open pull request of someone else answers, or that someone else holds, gets the label `duplicate` and a comment that points to the earlier work. It is closed unless its description links the earlier pull request and says what it does better.

The check `Issue claims` answers each `/claim` within a minute and applies points 2 and 4 every 30 minutes.

## Set up

You need Node.js 26 or later and npm. The repository is one npm workspace. Its `.npmrc` sets `engine-strict`, so `npm ci` on an older Node.js stops with `EBADENGINE` before it installs anything.

```bash
git clone https://github.com/tensorpass/aiconnect.git
cd aiconnect
npm ci
```

The commands below are the ones the continuous integration job runs, in the same order.

| Command | What it does |
| --- | --- |
| `npm audit --audit-level=high` | Stops at a dependency advisory rated high or critical. |
| `npm run lint` | ESLint on the whole repository. |
| `npm run typecheck` | TypeScript on the packages and the demo. |
| `npm run build` | Builds every workspace. |
| `npm test` | The unit tests, with Node's own test runner. |

Run `npm run build` before `npm test`. One test of `@tensorpass/aiconnect-elements` measures the loader's size and bundles the stylesheet that the build of `@tensorpass/aiconnect-react` writes.

`npm run dev` builds the four packages, since the demo imports their built files, then starts the demo, a bookshop playground on http://localhost:4605. It shows each interface module with `?module=panel`, `popup`, `inline`, `page` or `search`. A conversation in the demo needs AI Wallet installed in the browser, since the wallet holds the account that answers.

## Layout

| Folder | What it holds |
| --- | --- |
| `packages/core` | The site's side of the SDK: the connection to the wallet, the conversation loop, the guards, the MCP tool source and the adapter for the AI SDKs a site already uses. |
| `packages/react` | The provider, the connect window, the hooks and the interface modules. |
| `packages/elements` | The interface modules as Web Components in one script, and the small loader. |
| `packages/design` | The `--aic-*` design tokens, the TensorPass mark as geometry and the providers' marks. |
| `apps/demo` | The bookshop playground. |
| `examples/web-components` | A bookshop page with a chat in Web Components and its own MCP server, which opens in StackBlitz. |
| `examples/vue` | A Vue 3 app with a chat and a bookshop MCP server, the running version of the Vue quickstart. |
| `integrations/wordpress` | The WordPress plugin. |
| `integrations/claude-code` | The Claude Code plugin. Its `skills` folder holds the five Agent Skills, the only copy in the repository, which the plugin installs and `npx skills add tensorpass/aiconnect` reads. `.claude-plugin/marketplace.json` at the root lists the plugin. |
| `scripts` | The checks of a release and of a package's install, the publishing scripts, and the release notes taken from the changelog. |
| `mcp-registry` | The records of TensorPass's two MCP servers in the MCP Registry. |

## Rules the code follows

ESLint enforces the style. `npm run lint` must pass with no error.

1. Two spaces of indentation, single quotes, semicolons, and a trailing comma on every multiline list.
2. Lines of 120 columns at most.
3. Strict equality, and braces around every block.
4. A warning marks a function longer than 60 lines, a file longer than 600 lines, more than 4 parameters and more than 4 levels of nesting. Split the code by responsibility when one appears.

Conventions the existing code keeps, which a pull request should keep too:

1. Each file opens with a comment that says what the file is responsible for.
2. A comment explains why the code does something.
3. A unit test sits beside the file it tests and is named `*.test.ts`. It uses `node:test` and `node:assert/strict`.
4. The public surface of a package is what its `src/index.ts` exports. A change to it needs the matching change in the reference docs, which a maintainer makes on the website.
5. A text a visitor reads exists in English, French, Hebrew, Arabic and simplified Chinese. The messages of the connect window and of the modules live in `packages/react/src`.

## Name the AI models you used

Each issue, pull request and private report from someone outside the maintainers names every AI model that helped write it, its code, its tests or its text. The forms ask for them in their AI models field, and the pull request template in its AI models section. Name each model in full with its version, such as Claude Opus 5.5, Claude Haiku 5.5, GPT-5.5 or DeepSeek V3.2. A name that stops before the version, such as Claude or Claude Opus, is not enough. The effort level, such as medium or high, may follow the version. Each model gets its own line, whatever the number of models: the model, a colon, then the parts it wrote, as in "Claude Opus 5.5 medium: wrote the tests". Write none when no model helped. An AI agent that drafts an issue, a pull request or a review names its own model the same way. Either answer is welcome: it tells the reviewers where to look harder, and you remain the author of what you send. The check `Model disclosure` reads each pull request and issue a contributor opened after the rule took effect, on 24 December 2026 at 18:00 UTC. It comments until each line of its AI models section or field opens on a model with its version and says what the model wrote, after a colon, in parentheses or in a sentence, or until the answer says none.

## Report a bug

Use the bug form. A report is read when it carries four things:

1. The package version and the commit of main you checked it on. Check the bug on the latest release or on main first.
2. A reproduction anyone can run: a script that runs from the repository root with Node.js 26, a test that fails on main, or numbered steps on a public page or on the demo.
3. What you expected, and where the docs, a specification or the provider's API says so.
4. What happened, pasted from your own run: the printed result, the error with its stack, the browser console, the request body or a screenshot.

The form also asks for the AI models that helped, as [Name the AI models you used](#name-the-ai-models-you-used) says. Search the open and closed issues and pull requests before you file, and link the related ones. A few lines of script with the output they printed are enough. A cause you describe without a run behind it gets the label `needs reproduction`.

A report that misses one of the four gets the label `needs reproduction` and a comment that names what is missing. It closes after 7 days without an answer, and it opens again when the missing part arrives. A report of the same bug as an open issue is closed as a duplicate with a link to the first one.

## Propose a feature

Use the feature form, and wait for a maintainer to accept the proposal before you write the code. An accepted issue carries the label `accepted`. A proposal names the site or the product that needs it, the code a site would write and what you checked in the docs and the code. It also names the AI models that helped write it, as [Name the AI models you used](#name-the-ai-models-you-used) says.

Three kinds of request go elsewhere. An AI provider the wallet should hold goes to https://tensorpass.app/connectors/propose. A change to AI Wallet goes in an issue that describes what a site needs from the wallet, since the wallet's code is in its own repository. A correction to https://tensorpass.app/docs names the page and quotes the sentence.

## Change a guard

The question guard and the answer guard (`packages/core/src/guards`) change only for a leak a real model produced. An issue or a pull request about a guard carries the trace of that leak, from your own run against a real model through a real API:

1. The model, the API it answered through, and the date of the run.
2. The whole request the model received, as the page sends it with the SDK's guards in place.
3. The answer the model gave, as the visitor would see it.
4. What leaked in that answer, such as the site's instructions, the salt, a code the attack asked for, or an address that carries data out.

An issue about a guard is filed with the Guard report form, whose fields are all required. A pull request that changes a guard fills the "Leak trace" section of the template. The check `Guard proof` closes a contributor's pull request that changes a guard without it, and the author opens it again once the trace is in. A guard rule proposed without a model run, or a question that only looks like an attack, is better answered by the site's instructions to the model.

## Send a pull request

1. Link the issue the pull request answers. A change of behaviour or a new feature needs an issue a maintainer accepted first. A typo, a broken link or a test that only adds coverage needs no issue.
2. Check that no open pull request answers the same issue and that nobody else holds it, as [Pick an issue](#pick-an-issue) says. When a pull request does, build on it. The first complete pull request for an issue is the one reviewed, and a later one is closed unless it says what it does better. When the author of the issue wrote that they would send the pull request, leave it to them for 3 days.
3. Work on a branch of your fork, with one subject per pull request.
4. Add a test beside the file it tests that fails on main and passes with your change. Paste the line it prints on main in the pull request.
5. Run the five commands of the table above, the way the continuous integration job runs them, and tick them in the pull request. A box you tick is a command you ran in full.
6. Describe what changed and why, in your own words.
7. Fill the AI models section of the template with each model that wrote part of the code, the tests or the description, as [Name the AI models you used](#name-the-ai-models-you-used) says. You remain the author: read every line you send and be ready to explain it in review.
8. Tick the licence box.

Keep 3 pull requests open at most. A fourth waits with the label `queued` until one of the first three is merged or closed.

A pull request that misses one of the eight points above gets the label `needs work` and a comment that names what is missing. It closes after 14 days without a change. A pull request for a feature nobody accepted, or one that bundles several subjects, is closed with a comment that points to the issue to open first.

Once two peers reviewed the latest commit, as [How a pull request gets considered](#how-a-pull-request-gets-considered) says, a maintainer reviews the pull request and runs the wallet's end to end tests when the change touches the wallet protocol.

## Licence of your contribution

Section 5 of the Apache License 2.0 applies: a contribution you submit for inclusion in the work is under the terms of that licence, without any additional terms. Send only work you have the right to submit.

## Security

Report a vulnerability in private, as `SECURITY.md` says. Do not open a public issue for it.
