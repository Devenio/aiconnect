// The notice the peer review workflow posts on a contributor's pull request: the rule, how to review in a few clicks,
// and the two review blocks a reviewer copies with GitHub's copy button. Each block holds its heading and an HTML
// comment of guidance, which sectionText drops, so a block pasted without the reviewer's own text counts for nothing.

import { DIRECTION_HEADING, TECHNICAL_HEADING } from './peerReview.mjs';

export const NOTICE_MARKER = '<!-- peer-review-notice -->';

const TECHNICAL_GUIDANCE = 'The commit you reviewed, the commands you ran and what they printed, what you tested by'
  + ' hand, the regressions you looked for, and the AI models that helped write this review, each in full with its'
  + ' version, or none. Write your text below this line.';
const DIRECTION_GUIDANCE = 'Why merging this pull request matters for where the SDK and the apps are going: what it'
  + ' brings to sites and visitors, the rule of the direction in CONTRIBUTING.md it follows (its number), and why it'
  + ' breaks none of the others, and the AI models that helped write this review, each in full with its version,'
  + ' or none. Write your text below this line.';

// One review section as a fenced block, which GitHub shows with a copy button.
export function reviewBlock(heading, guidance) {
  return ['```markdown', `## ${heading}`, '', `<!-- ${guidance} -->`, '', '```'].join('\n');
}

export function noticeText({ ruleUrl }) {
  return [
    NOTICE_MARKER,
    'Thanks for this pull request.',
    '',
    'It is taken into consideration once two people other than you have approved its latest commit, one with a'
      + ' technical review and one with a direction review. A maintainer then reviews it and decides. Anyone may'
      + ' review, including friends, and a new commit needs the two approvals again.',
    '',
    'To review it: click Details next to the Peer review check, click Review changes, paste one of the two blocks'
      + ' below with its copy button, write your text under it, choose Approve and submit. A comment on this pull'
      + ' request that starts with one of the two blocks and holds your text counts as well, for the latest commit'
      + ' pushed before you posted it.',
    '',
    reviewBlock(TECHNICAL_HEADING, TECHNICAL_GUIDANCE),
    '',
    reviewBlock(DIRECTION_HEADING, DIRECTION_GUIDANCE),
    '',
    `The rule and the direction of the project: ${ruleUrl}`,
  ].join('\n');
}
