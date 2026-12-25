// This module holds the AI model disclosure of CONTRIBUTING.md, section "Name the AI models you used", as pure
// functions: a pull request or an issue from someone outside the maintainers names every AI model that helped write
// it, in full with its version, or says none. Each line of the answer holds the model, a colon, then the parts it
// wrote. The pull request template asks for the models after "Models:" in its "## AI models" section. Each issue form
// asks for them in its AI models field, which GitHub writes into the issue body as a "### AI models" heading followed
// by the answer. A template asks for an answer and has no way to refuse a wrong one: pull request #1349, opened on
// 24 December 2026 at 16:53 UTC before the rule, named "Claude (Anthropic)" and "ChatGPT" in the "## AI assistance"
// section of the old template.
//
// Three answers written on 24 December 2026 after the rule follow it in another shape. Issue #1357 repeated the label
// "AI models:" above a sentence that says none. Pull request #1366 put the parts in parentheses after the model, and
// issue #1375 wrote them as a sentence after the model. The check reads these shapes too, as the comments of entries,
// saysNone and proseProblem say.

export const DISCLOSURE_MARKER = '<!-- model-disclosure -->';

// #1343 (commit 63f69c5) merged and made the rule on 24 December 2026 at 18:00:02 UTC. A pull request or an issue
// created before that instant was written under the old template, and the maintainers chose to leave those as their
// authors wrote them, so the check skips them even when their author edits them or pushes a commit later.
export const RULE_MERGED_AT = '2026-12-24T18:00:02Z';

// The sentences on a failing answer quote at most this many of its lines, each cut to this many characters, so the
// comment stays short whatever the body holds.
const QUOTED_LINES = 5;
const QUOTED_LENGTH = 80;

// MODELS_LABEL matches the label "Models:" that the pull request template writes before the answer, in bold or not.
const MODELS_LABEL = /^\s*(?:[*_]{2})?models(?:[*_]{2})?\s*:(?:[*_]{2})?/i;
// LEADING_LABEL matches the label an author writes again at the start of a line, such as "AI models:", "Models:" or
// "**AI models:**", with the answer after it on the same line or on the next ones.
const LEADING_LABEL = /^(?:[*_]{2})?(?:ai\s+)?models?(?:[*_]{2})?\s*:(?:[*_]{2})?\s*/i;
const CHECKBOX = /^\s*[-*+]\s+\[[ xX]\]/;
const BULLET = /^(?:[-*+•]|\d+[.)])\s+/;
// GitHub writes this for a form field left empty.
const NO_RESPONSE = '_No response_';

// visibleLines returns the body as a reader sees it, one entry per line. A body edited on github.com comes with CRLF
// line ends. GitHub hides an HTML comment, and an HTML comment left open hides the rest of the body.
function visibleLines(body) {
  return (body ?? '').replace(/\r\n?/g, '\n').replace(/<!--[\s\S]*?(?:-->|$)/g, '').split('\n');
}

// sectionLines returns the lines under the heading of the given level and name, up to the next heading of that level
// or above. It returns null when the body has no such heading.
function sectionLines(lines, level, name) {
  const heading = `${'#'.repeat(level)} ${name}`;
  const start = lines.findIndex((line) => line.trim().replace(/\s+/g, ' ').toLowerCase() === heading);
  if (start < 0) {
    return null;
  }
  const rest = lines.slice(start + 1);
  const next = new RegExp(`^#{1,${level}}\\s`);
  const end = rest.findIndex((line) => next.test(line));
  return rest.slice(0, end < 0 ? rest.length : end);
}

// answerLines returns the answer in a section. The answer starts after the section's "Models:" label, or at the top
// of the section when its author removed the label, and stops at the first checkbox, which in the pull request
// template is "I read every line of this change".
function answerLines(section) {
  const label = section.findIndex((line) => MODELS_LABEL.test(line));
  const lines = label < 0 ? section : [section[label].replace(MODELS_LABEL, ''), ...section.slice(label + 1)];
  const box = lines.findIndex((line) => CHECKBOX.test(line));
  return box < 0 ? lines : lines.slice(0, box);
}

// entries returns the lines of an answer that hold text, each without its list mark (-, *, + or 1.) and without a
// label written again at its start, as answerLines drops the "Models:" label of the template. Issue #1357, opened on
// 24 December 2026, wrote "AI models:" again under the field's heading, above its answer, and an author may write
// "AI models: none" on one line.
function entries(lines) {
  return lines
    .map((line) => line.trim().replace(BULLET, '').trim().replace(LEADING_LABEL, '').trim())
    .filter((line) => line !== '' && line !== NO_RESPONSE);
}

// An answer that says none starts with one of these words, as "none", "None, I wrote it by hand", "No AI was used"
// and "No AI model was used to run or reproduce this", the answer of issue #1357, do.
const NONE_START = /^(?:none|no\s+(?:ai|models?))\b/i;

// Contributors write the names of these models and tools without a version. This list only guards the reading of an
// answer that says none, so that "No AI model wrote the tests but Claude did" fails: a line that says none holds no
// model. Everywhere else the check reads the shape of a name and holds no list of the models that exist.
const KNOWN_BARE_NAMES = [
  'Claude', 'ChatGPT', 'Copilot', 'Gemini', 'GPT', 'Grok', 'Codex', 'DeepSeek', 'Qwen', 'Llama', 'Mistral', 'Cursor',
];
const KNOWN_BARE_NAME = new RegExp(`\\b(?:${KNOWN_BARE_NAMES.join('|')})\\b`, 'i');

// saysNone tells whether the only line of an answer says that no model helped. The line starts with NONE_START, and
// it names no model. A line that names a model with its version, as namesVersionedModel reads the whole line, goes to
// lineProblem as a model line, and a line that holds a name of KNOWN_BARE_NAMES as a word fails there too. The shape
// test reads a number after a word as a version, so "None, I wrote it in 2 hours" goes to lineProblem and fails.
function saysNone(entry) {
  const text = entry.replace(/[*_`]/g, '');
  return NONE_START.test(text) && !namesVersionedModel(text) && !KNOWN_BARE_NAME.test(text);
}

// namesVersionedModel tells whether one name carries a version: one of its words holds a letter and a digit, as
// GPT-5.5, V3.2, o3 or 4o do, or a word of letters comes before a number, as in Claude Opus 5.5, Gemini 3 Pro or
// Qwen 3. "Claude", "Claude Opus", "ChatGPT", "Claude (Anthropic)" and "Copilot" carry none.
export function namesVersionedModel(name) {
  const words = name.split(/[\s()[\]{},;"'`*/|<>]+/).filter(Boolean);
  return words.some((word, i) => (/\p{L}/u.test(word) && /\d/.test(word))
    || (/^\d+(?:\.\d+)*\.?$/.test(word) && /^\p{L}+$/u.test(words[i - 1] ?? '')));
}

// SEPARATOR matches the separators between the names of several models before a line's colon.
const SEPARATOR = /[,;&+/]|\band\b/gi;

// PROVIDER_PATH matches a provider's id written before a model's id, as OpenRouter writes them: a lowercase word of
// letters, digits and hyphens, then a slash with no space around it, as in anthropic/claude-opus-5.5, openai/gpt-5.5
// or meta-llama/llama-4-maverick. Its slash belongs to the model's name and separates no two models.
const PROVIDER_PATH = /(^|[\s,;&+(])([a-z][a-z0-9-]*)\/(?=[^\s/])/g;
// JOINED stands for the slash of a provider's path while the names are split. It is a character of Unicode's private
// use area.
const JOINED = '\uE000';

// namesOf returns the names in the text before a line's colon, one per model. A separator inside parentheses stays
// part of its name, so "Claude Opus 5.5 (high, thinking)" reads as one name, and so does a provider's path such as
// "anthropic/claude-opus-5.5".
function namesOf(text) {
  const kept = text
    .replace(PROVIDER_PATH, `$1$2${JOINED}`)
    .replace(/\([^()]*\)/g, (group) => group.replace(SEPARATOR, ' '));
  return kept
    .split(SEPARATOR)
    .map((name) => name.replaceAll(JOINED, '/').trim())
    .filter((name) => name.replace(/[*_`]/g, '') !== '');
}

// Effort levels and variants may follow a model's version, as in "Claude Opus 5.5 medium" or "GPT-5.5 mini". In a
// line without a colon, these words stay part of the model's name.
const EFFORT_WORDS = new Set([
  'low', 'medium', 'high', 'xhigh', 'max', 'thinking', 'mini', 'pro', 'flash', 'nano', 'preview', 'turbo', 'instruct',
  'coder',
]);

// These articles, conjunctions and prepositions open a phrase other than what a model did, as in "and ChatGPT",
// "with Copilot" or "for 2 hours". In a line without a colon, the first word of prose after the name must read as a
// verb, which means it is none of them.
const NOT_VERBS = new Set([
  'a', 'an', 'the', 'and', 'or', 'nor', 'but', 'with', 'without', 'via', 'for', 'in', 'on', 'at', 'by', 'from',
  'through', 'to', 'of', 'as', 'plus', 'into', 'inside', 'within', 'under',
]);

// wordText returns a word without the punctuation and the Markdown around it, so "(drafted" gives "drafted".
function wordText(word) {
  return word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
}

// isProse tells whether a word belongs to the sentence around a model's name: it starts with a lowercase letter,
// holds no digit and is no effort word. "wrote", "the" and "for" are prose, while "o3", "gpt-5.5" and
// "anthropic/claude-opus-5.5" are the ids of models and "medium" is an effort level.
function isProse(word) {
  const text = wordText(word);
  return /^\p{Ll}/u.test(text) && !/\d/.test(text) && !EFFORT_WORDS.has(text);
}

// proseReading splits a line without a colon into the model's name and the parts it wrote. The name runs from the
// start of the line up to its first parenthesis or its first word of prose other than "and", the word the names split
// on, whichever comes first. The parts are the rest of the line.
function proseReading(line) {
  const open = line.indexOf('(');
  const head = open < 0 ? line : line.slice(0, open);
  const stop = [...head.matchAll(/\S+/g)].find(([word]) => isProse(word) && wordText(word) !== 'and');
  const end = stop?.index ?? head.length;
  return { name: line.slice(0, end), parts: line.slice(end) };
}

// quoted puts a line of the body in inline code, so that an @name or a #number it holds notifies or links nothing.
function quoted(line) {
  const text = line.replace(/`/g, '\'');
  return `\`${text.length > QUOTED_LENGTH ? `${text.slice(0, QUOTED_LENGTH)}…` : text}\``;
}

function joined(items) {
  return items.length === 1 ? items[0] : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;
}

// shapeSentence returns the sentence on a line that does not say which model wrote what.
function shapeSentence(line) {
  return `The line ${quoted(line)} does not say which model wrote what: write the model with its version, a colon,`
    + ' then the parts it wrote.';
}

// bareNamesSentence returns the sentence on the names of a line that carry no version, or null when each name of the
// line carries one.
function bareNamesSentence(line, names) {
  const bare = names.filter((name) => !namesVersionedModel(name));
  if (bare.length === 0) {
    return null;
  }
  const verb = bare.length === 1 ? 'names' : 'name';
  return `In the line ${quoted(line)}, ${joined(bare.map(quoted))} ${verb} no AI model with its version.`;
}

// proseProblem returns the sentence on a line without a colon, or null for a line that opens on a model with its
// version and goes on with what the model did. proseReading gives the name and the parts. A versioned name stands at
// the start of the line when the words before its first parenthesis and its first word of prose, other than an
// effort word or "and", hold a version by the shape test of namesVersionedModel. Each name the line gives, split as
// namesOf splits them, needs its version, and the first word of prose of the parts must be none of NOT_VERBS. These
// lines pass:
//
//   Gemini 4 Neon High (drafted initial unit tests and PR description; reviewed and verified locally)
//   OpenAI GPT-6 (Codex) identified the issue, ran the reproduction locally, tested the proposed change
//   Claude Opus 5.5 medium wrote the tests
//   GPT-5.5 (reviewed the diff)
//   Claude Opus 5.5 and GPT-5.5 reviewed the diff
//
// The first is the answer of pull request #1366 and the second starts the answer of issue #1375, both opened on
// 24 December 2026. "Claude wrote 3 tests", "ChatGPT helped with 2 files" and "I used Claude for 2 hours" fail, as
// their names Claude, ChatGPT and I hold no version. "Claude (wrote the tests)" fails on Claude. "Claude for 2 hours
// wrote the tests" fails on Claude, while the same words before a colon pass, since the shape test reads "for 2" as a
// version. The name stops at the first parenthesis, so "ChatGPT (GPT-5.5) wrote the tests" fails on ChatGPT, while
// "ChatGPT (GPT-5.5): wrote the tests" passes. "Claude Opus 5.5 (high)" fails, as it says nothing the model did, and
// "Claude Opus 5.5 or ChatGPT wrote the tests" fails on "or". A line whose names all lack a version gets the sentence
// of shapeSentence, and a line that names at least one model with its version gets the sentence on the names that
// lack it.
function proseProblem(line) {
  const { name, parts } = proseReading(line);
  const names = namesOf(name);
  const verb = parts.split(/\s+/).find((word) => isProse(word));
  if (verb === undefined || NOT_VERBS.has(wordText(verb)) || !names.some((each) => namesVersionedModel(each))) {
    return shapeSentence(line);
  }
  return bareNamesSentence(line, names);
}

// lineProblem returns the sentence on a line of an answer that breaks the rule, or null for a line that holds the
// model, a colon, then the parts it wrote, as the template's example "Claude Opus 5.5 medium: wrote the tests" does.
// The words after the colon say what a model wrote and never count as its name, so "Claude: wrote 3 tests" fails.
// Several models may share a line when they wrote the same parts, each with its version: "Claude Opus 5.5, GPT-5.5:
// reviewed the diff". The check reads the shape of each name alone and holds no list of the models and versions that
// exist, so "Claude Opus 9.9: wrote the tests" passes, and so does a name with a number in its words, such as "Claude
// for 2 hours: wrote the tests". A provider's path passes as one name when its provider is in lowercase, so
// "openai/gpt-5.5" passes and "ChatGPT/GPT-5.5", two names, fails on ChatGPT. proseProblem reads a line without a
// colon.
function lineProblem(line) {
  const colon = line.indexOf(':');
  if (colon < 0) {
    return proseProblem(line);
  }
  const names = namesOf(line.slice(0, colon));
  const parts = line.slice(colon + 1).replace(/[*_`]/g, '').trim();
  if (names.length === 0 || parts === '') {
    return shapeSentence(line);
  }
  return bareNamesSentence(line, names);
}

// answerVerdict returns the verdict on the lines of an answer. place is the subject of the sentence on an empty
// answer, such as "The AI models field". A failing answer gets one sentence per failing line, five at most.
function answerVerdict(lines, place) {
  const named = entries(lines);
  if (named.length === 0) {
    return { ok: false, missing: `${place} is empty.` };
  }
  if (named.length === 1 && saysNone(named[0])) {
    return { ok: true };
  }
  const problems = named.map(lineProblem).filter(Boolean);
  if (problems.length === 0) {
    return { ok: true };
  }
  const shown = problems.slice(0, QUOTED_LINES);
  const others = problems.length - shown.length;
  if (others > 0) {
    shown.push(`${others} other ${others === 1 ? 'line breaks' : 'lines break'} the same rule.`);
  }
  return { ok: false, missing: shown.join(' ') };
}

// pullRequestDisclosure returns the verdict on a pull request's description, which it reads in the "## AI models"
// section.
export function pullRequestDisclosure(body) {
  const lines = visibleLines(body);
  const section = sectionLines(lines, 2, 'ai models');
  if (section === null) {
    const old = sectionLines(lines, 2, 'ai assistance') !== null;
    return {
      ok: false,
      missing: old
        ? 'The description has the AI assistance section of the template used before 24 December 2026 and no AI'
          + ' models section.'
        : 'The description has no AI models section.',
    };
  }
  return answerVerdict(answerLines(section), 'The Models line of the AI models section');
}

// issueDisclosure returns the verdict on an issue's body, which it reads in the "### AI models" field its form wrote.
export function issueDisclosure(body) {
  const section = sectionLines(visibleLines(body), 3, 'ai models');
  if (section === null) {
    return { ok: false, missing: 'The issue has no AI models field.' };
  }
  return answerVerdict(answerLines(section), 'The AI models field');
}

export function predatesRule(createdAt) {
  return Date.parse(createdAt) < Date.parse(RULE_MERGED_AT);
}

// disclosureOf returns the verdict on a pull request or an issue as the check reads it. kind is 'pull request' or
// 'issue', and createdAt is the item's created_at. An item created before the rule passes with predatesRule set,
// whatever its body holds.
export function disclosureOf({ kind, body, createdAt }) {
  if (predatesRule(createdAt)) {
    return { ok: true, predatesRule: true };
  }
  return kind === 'pull request' ? pullRequestDisclosure(body) : issueDisclosure(body);
}

function whereToWrite(kind) {
  if (kind === 'pull request') {
    return [
      'In the AI models section of the description, each line after Models: holds one model, a colon, then the parts'
        + ' it wrote, as in this example:',
    ];
  }
  return [
    'In the AI models field of the issue, each line holds one model, a colon, then what it did, as in this example:',
  ];
}

function issueWithoutForm(kind) {
  if (kind === 'pull request') {
    return [];
  }
  return [
    'An issue opened without a form has no AI models field. Add a line `### AI models` at the end of the description'
      + ' and write the models under it.',
    '',
  ];
}

// disclosureComment returns the comment the check posts on a pull request or an issue whose answer fails, with the
// sentence of the verdict.
export function disclosureComment({ kind, missing, contributingUrl }) {
  const edited = kind === 'pull request' ? 'the description of this pull request' : 'this issue';
  const answer = kind === 'pull request' ? 'the section' : 'the field';
  return [
    DISCLOSURE_MARKER,
    `Thanks for this ${kind}. Since 24 December 2026, each pull request and issue from a contributor names every AI`
      + ' model that helped write it, in full with its version, or says none.',
    '',
    missing,
    '',
    ...whereToWrite(kind),
    '',
    '    Claude Opus 5.5 medium: wrote the tests',
    '',
    'A name that stops before the version, such as Claude or Claude Opus, is not enough. The effort level, such as'
      + ' medium, may follow the version. Write none when no model helped.',
    '',
    ...issueWithoutForm(kind),
    `[CONTRIBUTING.md](${contributingUrl}#name-the-ai-models-you-used) gives the rule in its section Name the AI models`
      + ' you used.',
    '',
    `The check Model disclosure runs again each time you edit ${edited}. Once each line of ${answer} holds a model`
      + ' with its version, a colon and what it did, or the answer says none, the check deletes this comment.',
  ].join('\n');
}
