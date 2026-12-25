// These tests cover the AI model disclosure: which answers of a pull request's AI models section and of an issue's AI
// models field pass, which fail with which sentence, the skip of the items created before the rule, and the comment
// the check posts. The pull request bodies start from the real pull request template, and the issue bodies follow the
// way GitHub writes the answers of the three issue forms. modelDisclosureBodies.json holds the bodies of issue #1357,
// pull request #1366 and issue #1375 as their authors wrote them on 24 December 2026, with the dates GitHub gave
// them.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  DISCLOSURE_MARKER, disclosureComment, disclosureOf, issueDisclosure, namesVersionedModel, predatesRule,
  pullRequestDisclosure, RULE_MERGED_AT,
} from './modelDisclosure.mjs';

const TEMPLATE = readFileSync(new URL('../PULL_REQUEST_TEMPLATE.md', import.meta.url), 'utf8');
const FORMS = ['bug_report', 'feature_request', 'guard_report']
  .map((name) => readFileSync(new URL(`../ISSUE_TEMPLATE/${name}.yml`, import.meta.url), 'utf8'));
const CONTRIBUTING = 'https://github.com/tensorpass/aiconnect/blob/main/CONTRIBUTING.md';
const REAL_BODIES = JSON.parse(readFileSync(new URL('./modelDisclosureBodies.json', import.meta.url), 'utf8'));

// pullRequest answers the Models line of the template: a one line answer goes on the label's line, a longer one under
// it.
function pullRequest(answer, template = TEMPLATE) {
  const line = answer.includes('\n') ? `Models:\n${answer}` : `Models: ${answer}`;
  return template.replace(/^Models:$/m, () => line);
}

// issue writes an issue body as GitHub writes a form's answers: each field as "### <label>", a blank line and the
// answer, and "_No response_" for an optional field left empty.
const FIELDS = [
  ['Part', '@tensorpass/aiconnect'],
  ['Version and commit', '0.1.27, main at 63f69c5'],
  ['Reproduction', '1. Run `node repro.mjs` from the repository root with Node.js 26.'],
  ['Expected', 'The answer streams, as the docs page Streaming says.'],
  ['Actual', 'TypeError: Cannot read properties of undefined (reading \'delta\')'],
  ['Browser and system', 'Node.js 26.15.0'],
  ['Account that answered', '_No response_'],
];
const AFTER = [
  ['Guards', '- [X] This report is not about the question guard or the answer guard.'],
  ['Checks', '- [X] I searched the open and closed issues and pull requests, and I link any that are related above.\n'
    + '- [X] I ran the reproduction myself, and the actual output above comes from that run.'],
];

function issue(answer, { before = FIELDS, after = AFTER } = {}) {
  return [...before, ['AI models', answer], ...after].map(([label, value]) => `### ${label}\n\n${value}`).join('\n\n');
}

// OLD_SECTION holds the section of the template used before 24 December 2026, as pull request #1349 filled it.
const OLD_SECTION = [
  '## AI assistance',
  '',
  '* [ ] No AI tool wrote any part of this pull request.',
  '* [x] An AI tool helped: Claude (Anthropic) wrote the code, the tests, the workflow step and the first draft of'
    + ' this description. ChatGPT reviewed the plan, the diff and the CI runs.',
  '* [x] I read every line of this change and can explain it in review.',
].join('\n');

function withoutModelsSection(template) {
  return template.replace(/^## AI models\n[\s\S]*?(?=^## )/m, '');
}

// PASSING holds answers whose lines each hold the model with its version, a colon, then the parts it wrote, or that
// say none. It also holds the shapes the check reads beyond the colon: the parts in parentheses after the model or in
// a sentence after it, a one line answer that says none in a sentence, and a line that repeats the label. Each one
// passes in a pull request and in an issue.
const PASSING = [
  'AI models: none',
  '**AI models:** None.',
  'AI models: Claude Opus 5.5 medium: wrote the tests',
  'Models: GPT-5.5: reviewed the diff',
  'Claude Opus 5.5: wrote the code',
  'Claude Opus 5.5 medium: wrote the tests',
  'Claude Haiku 5.5: reviewed the diff',
  'GPT-5.5: drafted the description',
  'GPT-5.5 high: drafted the description',
  'DeepSeek V3.2: wrote the parser',
  'Gemini 3 Pro: checked the plan',
  'Qwen 3: translated the README',
  'o3: found the bug',
  'GPT-4o: wrote the first draft',
  '4o: reviewed the wording',
  'gpt-4.1-mini through the OpenAI API: ran the leak',
  'claude-opus-5-5 xhigh: wrote the code',
  'Mistral Large 3: wrote the docs page',
  'Llama 4 Maverick: summarised the logs',
  'Kimi K2: wrote the fixture',
  'Grok 4.1: gave a second opinion on the design',
  'Claude Opus 5.5 (high): wrote the code',
  'Claude Opus 5.5 (high, thinking): wrote the code',
  '**Claude Opus 5.5**: wrote the code',
  '**Claude Opus 5.5:** wrote the code',
  'Claude Opus 5.5, GPT-5.5: reviewed the diff',
  'GPT-5.5/o3: wrote and checked the plan',
  'anthropic/claude-opus-5.5: wrote the tests',
  'openai/gpt-5.5, meta-llama/llama-4-maverick: reviewed the diff',
  'x-ai/grok-4.6 (high): drafted the proposal',
  'Claude Opus 5.5 and Gemini 3 Pro: wrote the tests',
  'Claude Opus 5.5 & GPT-5.5; o3 + Qwen 3: reviewed the diff',
  'Claude Opus 5.5 medium: wrote the code\nGPT-5.5: reviewed the diff',
  'Claude Opus 5.5 medium: wrote the code\n\nGPT-5.5: reviewed the diff',
  '- Claude Opus 5.5: wrote the code\n- Gemini 3 Pro: wrote the tests',
  '* o3: checked the plan\n* GPT-4o: wrote the description',
  '1. Qwen 3: wrote the parser\n2. Claude Sonnet 5.5 low: wrote the tests',
  'none',
  'None.',
  'NONE',
  '- none',
  'Claude Opus 5.5 medium wrote the tests',
  'Claude Opus 5.5 wrote the tests',
  '**Claude Opus 5.5** wrote the tests',
  'GPT-5.5 (reviewed the diff)',
  'Claude Opus 5.5 (high, thinking) wrote the code',
  'OpenAI GPT-6 (Codex) identified the issue and helped write this report. The output above is from that run.',
  'Gemini 4 Neon High (drafted the tests; reviewed and verified locally)',
  'Claude Opus 5.5 and GPT-5.5 reviewed the diff',
  'Claude Opus 5.5, GPT-5.5 (reviewed the diff)',
  'o3 found the bug',
  'anthropic/claude-opus-5.5 wrote the tests',
  'Claude Opus 5.5: wrote the code\nGPT-5.5 (reviewed the diff)\nGemini 3 Pro checked the plan',
  'No AI was used.',
  'None, I wrote it by hand.',
  'No AI model helped.',
  'No AI model was used to run or reproduce this, because the app could not be installed.',
  'no models were used',
  '- No AI was used.',
  'AI models:\nnone',
  '**AI models:**\n\nNo AI model was used.',
  'Models:\nClaude Opus 5.5: wrote the code',
];

// noColon returns the sentence on a line that does not say which model wrote what, such as a line with nothing after
// its colon or a line without a colon that opens on no model with its version.
function noColon(line) {
  return `The line \`${line}\` does not say which model wrote what: write the model with its version, a colon, then the`
    + ' parts it wrote.';
}

// FAILING holds answers that fail, with the sentence each one gets, given whole as a text or in part as a pattern.
// Each one fails in a pull request and in an issue.
const FAILING = [
  ['AI models: Claude: wrote the code', 'In the line `Claude: wrote the code`, `Claude` names no AI model with its version.'],
  ['Claude: wrote the code', 'In the line `Claude: wrote the code`, `Claude` names no AI model with its version.'],
  ['Claude Opus: wrote the code', /, `Claude Opus` names no AI model/],
  ['ChatGPT: reviewed the plan', /, `ChatGPT` names no AI model/],
  ['Claude (Anthropic): wrote the code', /, `Claude \(Anthropic\)` names no AI model/],
  ['Copilot: wrote the completions', /, `Copilot` names no AI model/],
  ['Claude: wrote 3 tests', /, `Claude` names no AI model/],
  ['Claude Sonnet: wrote the tests', /, `Claude Sonnet` names no AI model/],
  ['Claude Code: ran the tests', /, `Claude Code` names no AI model/],
  ['GitHub Copilot: wrote the completions', /, `GitHub Copilot` names no AI model/],
  ['Gemini: checked the plan', /, `Gemini` names no AI model/],
  ['DeepSeek: wrote the parser', /, `DeepSeek` names no AI model/],
  ['Cursor: edited the files', /, `Cursor` names no AI model/],
  ['5.5: wrote the tests', /, `5\.5` names no AI model/],
  ['Claude', noColon('Claude')],
  ['Claude Opus', noColon('Claude Opus')],
  ['ChatGPT', noColon('ChatGPT')],
  ['Claude (Anthropic)', noColon('Claude (Anthropic)')],
  ['Copilot', noColon('Copilot')],
  ['Claude Opus 5.5', noColon('Claude Opus 5.5')],
  ['GPT-5.5', noColon('GPT-5.5')],
  ['5.5', noColon('5.5')],
  ['Claude wrote 3 tests', noColon('Claude wrote 3 tests')],
  ['ChatGPT helped with 2 files', noColon('ChatGPT helped with 2 files')],
  ['I used Claude for 2 hours', noColon('I used Claude for 2 hours')],
  ['Claude (Anthropic) wrote the code, the tests and the first draft.', /^The line `Claude \(Anthropic\) wrote/],
  ['ChatGPT reviewed the plan, the diff and the CI runs.', /^The line `ChatGPT reviewed the plan/],
  ['An AI tool helped.', noColon('An AI tool helped.')],
  ['N/A', noColon('N/A')],
  ['Claude Opus 5.5:', noColon('Claude Opus 5.5:')],
  ['**Claude Opus 5.5:**', noColon('**Claude Opus 5.5:**')],
  [': wrote the tests', noColon(': wrote the tests')],
  ['Claude Opus 5.5 and ChatGPT: wrote the code', 'In the line `Claude Opus 5.5 and ChatGPT: wrote the code`,'
    + ' `ChatGPT` names no AI model with its version.'],
  ['Claude Opus 5.5, Claude: wrote the code', /, `Claude` names no AI model/],
  ['Claude Opus 5.5, GPT-5.5 and Copilot: reviewed the diff', /, `Copilot` names no AI model/],
  ['Claude & GPT-5.5: x', 'In the line `Claude & GPT-5.5: x`, `Claude` names no AI model with its version.'],
  ['ChatGPT/GPT-5.5: x', 'In the line `ChatGPT/GPT-5.5: x`, `ChatGPT` names no AI model with its version.'],
  ['openai/gpt: wrote the code', /, `openai\/gpt` names no AI model with its version\.$/],
  ['anthropic / claude: wrote the code', /, `anthropic` and `claude` name no AI model with its version\.$/],
  ['anthropic/claude-opus-5.5 and openai/chatgpt: x', /, `openai\/chatgpt` names no AI model/],
  ['Claude, Gemini and GPT-5.5: wrote the code', /, `Claude` and `Gemini` name no AI model with its version\.$/],
  ['Claude Opus 5.5 + Copilot: wrote the code', /, `Copilot` names no AI model/],
  ['GPT-5.5; Cursor: edited the files', /, `Cursor` names no AI model/],
  ['Claude Opus 5.5 AND chatgpt: wrote the code', /, `chatgpt` names no AI model/],
  ['Claude Opus 5.5: wrote the code\nChatGPT: reviewed the diff', /^In the line `ChatGPT: reviewed the diff`, `Chat/],
  ['- Claude Opus 5.5: wrote the code\n- Copilot: completions', /^In the line `Copilot: completions`, `Copilot`/],
  ['Claude\nChatGPT', `${noColon('Claude')} ${noColon('ChatGPT')}`],
  ['none\nClaude Opus 5.5: wrote the code', noColon('none')],
  ['', /^The (Models line of the AI models section|AI models field) is empty\.$/],
  ['   ', /is empty\.$/],
  ['_No response_', /is empty\.$/],
  ['<!-- Claude Opus 5.5: wrote the code -->', /is empty\.$/],
  ['Claude (wrote the tests)', noColon('Claude (wrote the tests)')],
  ['Claude Opus 5.5 (high)', noColon('Claude Opus 5.5 (high)')],
  ['GPT-5.5 (OpenAI)', noColon('GPT-5.5 (OpenAI)')],
  ['Claude for 2 hours wrote the tests', noColon('Claude for 2 hours wrote the tests')],
  ['Claude Opus 5.5 or ChatGPT wrote the tests', noColon('Claude Opus 5.5 or ChatGPT wrote the tests')],
  ['Claude Opus 5.5 and ChatGPT wrote the tests', 'In the line `Claude Opus 5.5 and ChatGPT wrote the tests`,'
    + ' `ChatGPT` names no AI model with its version.'],
  ['Claude Opus 5.5 and Copilot (wrote the code)', /, `Copilot` names no AI model with its version\.$/],
  ['Some AI helped', noColon('Some AI helped')],
  ['No AI model wrote the tests but Claude did', noColon('No AI model wrote the tests but Claude did')],
  ['No AI model was used, but GPT-5.5 checked the wording', /^The line `No AI model was used, but GPT-5\.5 checked/],
  ['None of it, chatgpt wrote it', noColon('None of it, chatgpt wrote it')],
  ['Nonetheless Claude wrote it', noColon('Nonetheless Claude wrote it')],
  ['No AI was used.\nClaude Opus 5.5: wrote the code', noColon('No AI was used.')],
  ['AI models:', /is empty\.$/],
  ['**AI models:**\n\nModels:', /is empty\.$/],
];

function assertFails(verdict, sentence) {
  assert.equal(verdict.ok, false);
  if (typeof sentence === 'string') {
    assert.equal(verdict.missing, sentence);
  } else {
    assert.match(verdict.missing, sentence);
  }
}

for (const answer of PASSING) {
  test(`a pull request passes with the answer ${JSON.stringify(answer)}`, () => {
    assert.deepEqual(pullRequestDisclosure(pullRequest(answer)), { ok: true });
  });
  test(`an issue passes with the answer ${JSON.stringify(answer)}`, () => {
    assert.deepEqual(issueDisclosure(issue(answer)), { ok: true });
  });
}

for (const [answer, sentence] of FAILING) {
  test(`a pull request fails with the answer ${JSON.stringify(answer)}`, () => {
    assertFails(pullRequestDisclosure(pullRequest(answer)), sentence);
  });
  test(`an issue fails with the answer ${JSON.stringify(answer)}`, () => {
    assertFails(issueDisclosure(issue(answer)), sentence);
  });
}

test('the pull request template holds the Models line the check reads, and each issue form the AI models field', () => {
  assert.match(TEMPLATE, /^## AI models$/m);
  assert.match(TEMPLATE, /^Models:$/m);
  assert.match(TEMPLATE, /^\* \[ \] I read every line of this change/m);
  for (const form of FORMS) {
    assert.match(form, /id: ai-models\n {4}attributes:\n {6}label: AI models\n(?:(?!\n {2}- )[\s\S])*required: true/);
  }
});

test('the pull request template as it comes fails on its empty Models line', () => {
  assert.deepEqual(pullRequestDisclosure(TEMPLATE), {
    ok: false,
    missing: 'The Models line of the AI models section is empty.',
  });
});

test('a pull request passes with its answer in the template\'s other shapes', () => {
  const crlf = pullRequest('Claude Opus 5.5 medium: wrote the tests').replace(/\n/g, '\r\n');
  const bold = TEMPLATE.replace(/^Models:$/m, '**Models:** GPT-5.5: reviewed the diff');
  const noLabel = TEMPLATE.replace(/^Models:$/m, 'Claude Opus 5.5: wrote the code');
  const noCheckbox = pullRequest('Claude Opus 5.5: wrote the code').replace(/^\* \[ \] I read every line.*$/m, '');
  const last = `${withoutModelsSection(TEMPLATE)}\n## AI models\n\nModels: DeepSeek V3.2: wrote the parser`;
  const spaced = pullRequest('GPT-5.5: reviewed the diff').replace(/^## AI models$/m, '## AI models  ');
  for (const body of [crlf, bold, noLabel, noCheckbox, last, spaced]) {
    assert.deepEqual(pullRequestDisclosure(body), { ok: true });
  }
});

test('a pull request without an AI models section fails, the section of the old template included', () => {
  const missing = { ok: false, missing: 'The description has no AI models section.' };
  assert.deepEqual(pullRequestDisclosure(withoutModelsSection(TEMPLATE)), missing);
  assert.deepEqual(pullRequestDisclosure(''), missing);
  assert.deepEqual(pullRequestDisclosure(null), missing);
  assert.deepEqual(pullRequestDisclosure('Fixes #1024. Claude Opus 5.5 wrote the tests.'), missing);
  assert.deepEqual(pullRequestDisclosure(TEMPLATE.replace('## AI models', '### AI models')), missing);
  const old = withoutModelsSection(TEMPLATE).replace('## Licence', `${OLD_SECTION}\n\n## Licence`);
  assert.deepEqual(pullRequestDisclosure(old), {
    ok: false,
    missing: 'The description has the AI assistance section of the template used before 24 December 2026 and no AI'
      + ' models section.',
  });
});

test('a pull request whose models sit where a reader never sees them, or outside the Models line, fails', () => {
  const hidden = TEMPLATE.replace(/^Models:$/m, 'Models: <!-- Claude Opus 5.5 -->');
  const open = TEMPLATE.replace(/^Models:$/m, 'Models: <!-- Claude Opus 5.5');
  const afterBox = TEMPLATE.replace(/(^\* \[ \] I read every line.*$)/m, '$1\n\nClaude Opus 5.5: wrote the code');
  const aboveLabel = TEMPLATE.replace(/^Models:$/m, 'Claude Opus 5.5: wrote the code\n\nModels:');
  const elsewhere = TEMPLATE
    .replace('## How it was checked', 'Claude Opus 5.5 wrote the code.\n\n## How it was checked');
  for (const body of [hidden, open, afterBox, aboveLabel, elsewhere]) {
    assert.deepEqual(pullRequestDisclosure(body), {
      ok: false,
      missing: 'The Models line of the AI models section is empty.',
    });
  }
});

test('an issue passes from each of the three forms, with CRLF line ends, and with its field last', () => {
  const feature = issue('GPT-5.5: drafted the proposal', {
    before: [['What you are trying to do', 'A shop.'], ['What you propose', 'An option.'], ['What you checked', 'X.']],
  });
  const guard = issue('Claude Haiku 5.5: wrote this report from my notes', {
    before: [['Version and commit', '0.1.21, main at e945440'], ['Model, provider and date', 'gpt-4.1-mini']],
    after: [['Checks', '- [X] The request and the answer above come from my own run.']],
  });
  const crlf = issue('Claude Opus 5.5 medium: wrote the reproduction script').replace(/\n/g, '\r\n');
  const last = issue('DeepSeek V3.2: found the bug', { after: [] });
  const api = 'The stream stops after 30 seconds.\n\n### AI models\n\nnone';
  for (const body of [feature, guard, crlf, last, api]) {
    assert.deepEqual(issueDisclosure(body), { ok: true });
  }
});

test('an issue without the field fails, an issue opened through the API without a form included', () => {
  const missing = { ok: false, missing: 'The issue has no AI models field.' };
  const withoutField = [...FIELDS, ...AFTER].map(([label, value]) => `### ${label}\n\n${value}`).join('\n\n');
  assert.deepEqual(issueDisclosure(withoutField), missing);
  assert.deepEqual(issueDisclosure('The stream stops after 30 seconds. Claude Opus 5.5 found it.'), missing);
  assert.deepEqual(issueDisclosure(''), missing);
  assert.deepEqual(issueDisclosure(null), missing);
  assert.deepEqual(issueDisclosure(issue('GPT-5.5: x').replace('### AI models', '## AI models')), missing);
  const hidden = issue('GPT-5.5: x').replace('### AI models\n\nGPT-5.5: x', '<!-- ### AI models\n\nGPT-5.5: x -->');
  assert.deepEqual(issueDisclosure(hidden), missing);
});

test('a version reads as a word with a letter and a digit, or as a number after a word of letters', () => {
  for (const name of ['GPT-5.5', 'V3.2', 'o3', '4o', 'Claude Opus 5.5', 'Gemini 3 Pro', 'Qwen 3', 'Claude Opus 5.5.']) {
    assert.equal(namesVersionedModel(name), true, name);
  }
  for (const name of ['Claude', 'Claude Opus', 'ChatGPT', 'Claude (Anthropic)', 'Copilot', '5.5', '(5.5)', '']) {
    assert.equal(namesVersionedModel(name), false, name);
  }
});

test('the check reads the shape of each name alone, which leaves the limits its comment states', () => {
  assert.deepEqual(issueDisclosure(issue('Claude Opus 9.9: wrote the tests')), { ok: true });
  assert.deepEqual(issueDisclosure(issue('Claude for 2 hours: wrote the tests')), { ok: true });
  assert.deepEqual(issueDisclosure(issue('chatgpt/gpt-5.5: wrote the tests')), { ok: true });
  assert.deepEqual(issueDisclosure(issue('None, I wrote it in 2 hours.')), {
    ok: false,
    missing: noColon('None, I wrote it in 2 hours.'),
  });
  assert.deepEqual(issueDisclosure(issue('ChatGPT (GPT-5.5): wrote the tests')), { ok: true });
  assert.deepEqual(issueDisclosure(issue('ChatGPT (GPT-5.5) wrote the tests')), {
    ok: false,
    missing: noColon('ChatGPT (GPT-5.5) wrote the tests'),
  });
});

test('the answers of #1357, #1366 and #1375 pass as their authors wrote them on 24 December 2026', () => {
  assert.deepEqual(REAL_BODIES.map(({ number, kind }) => [number, kind]),
    [[1357, 'issue'], [1366, 'pull request'], [1375, 'issue']]);
  for (const { number, kind, createdAt, body } of REAL_BODIES) {
    assert.equal(predatesRule(createdAt), false, `#${number}`);
    assert.deepEqual(disclosureOf({ kind, body, createdAt }), { ok: true }, `#${number}`);
  }
  const [noModel, parentheses, sentence] = REAL_BODIES.map(({ body }) => body);
  assert.match(noModel, /\n### AI models\n\nAI models:\n\nNo AI model was used to run or reproduce this, because/);
  assert.match(parentheses, /\nModels:\n- Gemini 4 Neon High \(drafted initial unit tests and PR description; /);
  assert.match(sentence, /\n### AI models\n\nOpenAI GPT-6 \(Codex\) identified the issue, ran the reproduction /);
});

test('the failing answer gets one sentence per line, five at most, each line in inline code and cut to 80 characters',
  () => {
    const many = Array.from({ length: 7 }, (_, i) => `Model ${'x'.repeat(i)}`).join('\n');
    const sentences = issueDisclosure(issue(many)).missing;
    assert.ok(sentences.startsWith(`${noColon('Model')} ${noColon('Model x')} `));
    assert.ok(sentences.endsWith(`${noColon('Model xxxx')} 2 other lines break the same rule.`));
    const long = `Claude ${'wrote the code '.repeat(10)}`.trim();
    assert.match(issueDisclosure(issue(long)).missing, /^The line `Claude wrote the code .{58}…` does not say/);
    assert.equal(issueDisclosure(issue('@octocat helped with `git bisect`')).missing,
      noColon('@octocat helped with \'git bisect\''));
    assert.equal(issueDisclosure(issue('@octocat & #1349: wrote it')).missing,
      'In the line `@octocat & #1349: wrote it`, `@octocat` and `#1349` name no AI model with its version.');
  });

test('an item created before the rule merged passes whatever its body, one created at the merge is checked', () => {
  assert.equal(RULE_MERGED_AT, '2026-12-24T18:00:02Z');
  const failing = 'Claude: wrote the code';
  for (const [kind, body] of [['pull request', pullRequest(failing)], ['issue', issue(failing)]]) {
    assert.deepEqual(disclosureOf({ kind, body, createdAt: '2026-12-24T17:59:59Z' }), { ok: true, predatesRule: true });
    assert.deepEqual(disclosureOf({ kind, body, createdAt: '2026-12-24T18:00:01Z' }), { ok: true, predatesRule: true });
    assert.deepEqual(disclosureOf({ kind, body, createdAt: '2026-12-24T18:00:02Z' }), {
      ok: false,
      missing: 'In the line `Claude: wrote the code`, `Claude` names no AI model with its version.',
    });
    assert.equal(disclosureOf({ kind, body, createdAt: '2026-12-25T09:00:00Z' }).ok, false);
  }
  const passing = disclosureOf({ kind: 'issue', body: issue('none'), createdAt: '2026-12-24T18:00:02Z' });
  assert.deepEqual(passing, { ok: true });
});

test('the comment carries its marker, the sentence of the verdict, an example line and the link to the rule', () => {
  const missing = 'In the line `Claude: wrote the code`, `Claude` names no AI model with its version.';
  const forPull = disclosureComment({ kind: 'pull request', missing, contributingUrl: CONTRIBUTING });
  const forIssue = disclosureComment({ kind: 'issue', missing, contributingUrl: CONTRIBUTING });
  for (const text of [forPull, forIssue]) {
    assert.ok(text.startsWith(`${DISCLOSURE_MARKER}\n`));
    assert.ok(text.includes(`\n${missing}\n`));
    assert.ok(text.includes('\n    Claude Opus 5.5 medium: wrote the tests\n'));
    assert.ok(text.includes(`(${CONTRIBUTING}#name-the-ai-models-you-used)`));
    assert.doesNotMatch(text, /[\u2013\u2014]/);
  }
  assert.match(forPull, /^Thanks for this pull request\./m);
  assert.match(forPull, /each time you edit the description of this pull request\./);
  assert.match(forPull, /each line after Models: holds one model, a colon, then the parts it wrote, as in this/);
  assert.doesNotMatch(forPull, /### AI models/);
  assert.match(forIssue, /^Thanks for this issue\./m);
  assert.match(forIssue, /Add a line `### AI models` at the end of the description/);
  assert.match(forIssue, /each time you edit this issue\./);
  assert.match(forIssue, /each line holds one model, a colon, then what it did, as in this example:/);
});
