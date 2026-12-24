# Review template

A pull request from someone outside the maintainers needs two peer reviews on its latest commit before a maintainer considers it, as [CONTRIBUTING.md](../CONTRIBUTING.md#how-a-pull-request-gets-considered) says. Each reviewer writes one of the two sections below.

1. Click "Details" next to the "Peer review" check of the pull request, or open its "Files changed" tab, click "Review changes", paste your section into the comment and choose "Approve". You may also post your section as a comment on the pull request. The bot's comment on the pull request holds both sections with a copy button.
2. Start your review with the heading exactly as it is written here. The check `Peer review` finds each review by the heading it starts with and counts it only when the section holds your own text.
3. Write one section per person. A review counts for the section it starts with, and when you post a second one, your latest counts.
4. After a new commit, review it again, since a review of an older commit no longer counts. A comment counts for the latest commit pushed before you posted it.

Ask for changes in place of approving when the pull request fails a test or breaks a rule of the direction.

## Technical review

<!--
The commit you reviewed.
The commands you ran, such as npm test, npm run lint or npm run e2e, and the lines they printed.
What you tested by hand, on the demo or on a site of your own, and how.
The regressions you looked for and what you found, such as another module, another wire format or the wallet protocol.
The AI models that helped write this review, each in full with its version, such as Claude Opus 5.5, or none.
-->

## Direction review

<!--
Why merging this pull request matters for where the SDK and the apps are going: what it brings to sites and visitors.
The rule of the direction of the project the pull request follows, by its number in CONTRIBUTING.md.
Your arguments: why the change follows that rule and breaks none of the others.
For a new option or a new public API: who needs it, and why the existing behaviour or an existing message cannot carry it.
For a roadmap step: the issue of the step, and how each part of the change matches its design.
The AI models that helped write this review, each in full with its version, such as Claude Opus 5.5, or none.
-->
