# AGENTS.md

Read this before you change the code of AI Connect or open a pull request for it.

## The rule for pull requests

A pull request from someone outside the maintainers is not considered until two people other than its author reviewed its latest commit, with a GitHub "Approve" review or with a comment on the pull request that starts with the heading of their review: one technical review that says what was run and tested, and one direction review that names the rule of the direction it follows, with arguments. A maintainer then reviews it and decides. A new commit needs both reviews again. [CONTRIBUTING.md](CONTRIBUTING.md#how-a-pull-request-gets-considered) states the rule in full.

## Before you write code

1. Read [the direction of the project](CONTRIBUTING.md#direction-of-the-project) and check the change follows one of its rules and breaks none. In short: no option for normal behaviour, no new public API for a rare case, a fix where the bug starts, accept what apps may legitimately send, a guard changes only for a leak a real model produced, and a roadmap step follows its design exactly.
2. A change of behaviour or a new feature needs an issue a maintainer accepted first.
3. Follow [the rules the code follows](CONTRIBUTING.md#rules-the-code-follows) and run the commands of the CI table there: `npm audit --audit-level=high`, `npm run lint`, `npm run typecheck`, `npm run build`, `npm test`.
4. Fill every section of the [pull request template](.github/PULL_REQUEST_TEMPLATE.md). In its AI models section, list your own model in full with its version, such as Claude Opus 5.5, and every other model that wrote part of the change, one per line: the model, a colon, then the parts it wrote. A name that stops before the version, such as Claude or Claude Opus, is not enough, and the effort level, such as medium, may follow the version. An issue you open fills the AI models field of its form the same way, and so does a private report sent as [SECURITY.md](SECURITY.md) says. [CONTRIBUTING.md](CONTRIBUTING.md#name-the-ai-models-you-used) states the rule.

## When you review a pull request

Write your review from the [review template](.github/REVIEW_TEMPLATE.md) and start it with its heading. End it with the AI models that helped write it, your own included, each in full with its version. Submit it with "Approve" on the latest commit, or post it as a comment on the pull request, which counts for the latest commit pushed before you posted it. A technical review says which commands you ran and what you tested by hand. A direction review names the rule by its number and gives the arguments.
