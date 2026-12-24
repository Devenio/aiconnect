## How this pull request gets considered

This pull request is considered once two people other than its author reviewed its latest commit, with a GitHub review submitted with Approve or with a comment on the pull request that starts with the heading of their review. One writes a technical review that says what they ran and tested and the regressions they looked for. The other writes a direction review that names the rule of the project's direction the change follows, with arguments. A new commit needs the two reviews again. A maintainer then reviews the pull request and decides. Anyone may review, including friends. [CONTRIBUTING.md](https://github.com/tensorpass/aiconnect/blob/main/CONTRIBUTING.md#how-a-pull-request-gets-considered) gives the rule, the direction and the review template.

Ilan posts personal updates for everyone who contributes here in [Updates from Ilan](https://github.com/tensorpass/aiconnect/discussions/742). Click Subscribe on that page to get each one.

* [ ] I asked two people to review the latest commit, one with a technical review and one with a direction review, as CONTRIBUTING.md says.

## Issue

<!--
Fixes #number. A change of behaviour or a new feature needs an issue a maintainer accepted first, with the label `accepted` or a maintainer's reply that agrees.
A typo, a broken link or a test that only adds coverage needs no issue.
When another open pull request answers the same issue, link it and say what this one does better.
-->

## What changes and why

<!-- In your own words: what the code did before, what it does now, and why the new behaviour is right. -->

## How it was checked

<!--
Name the test you added or changed, and paste the line it prints when it fails on main.
Say what you ran by hand, such as the demo or an SDK through AiConnect.fetch.
A change to the public surface of a package (its src/index.ts) says so here, since the reference docs follow it.
-->

* [ ] `npm audit --audit-level=high`
* [ ] `npm run lint`
* [ ] `npm run typecheck`
* [ ] `npm run build`
* [ ] `npm test`
* [ ] This pull request has one subject.

## Leak trace

<!--
Required for a pull request that changes the question guard or the answer guard (packages/core/src/guards).
Fill each line from your own run against a real model through a real API. A guard pull request without it is closed
by a check. Leave the section empty for any other change.
-->

Model, provider and date:
Request sent to the model:
Answer of the model:
What leaked:

## AI models

<!--
List every AI model that wrote or checked part of this pull request, the code, the tests or this description, one per
line: the model, a colon, then the parts it wrote, as in "Claude Opus 5.5 medium: wrote the tests". Name each in full
with its version, such as Claude Opus 5.5, Claude Haiku 5.5, GPT-5.5 or DeepSeek V3.2. A name that stops before the
version, such as Claude or Claude Opus, is not enough. The effort level, such as medium or high, may follow the
version. An AI agent that drafts this pull request lists its own model the same way. Write none when no model helped.
Either answer is welcome: it tells the reviewers where to look harder.
-->

Models:

* [ ] I read every line of this change and can explain it in review.

## Licence

* [ ] This contribution is mine to submit, under the Apache License 2.0 as section 5 of `LICENSE` says.
