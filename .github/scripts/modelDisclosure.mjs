// The AI model disclosure of CONTRIBUTING.md, section "Name the AI models you used", as pure functions: a pull request
// or an issue from someone outside the maintainers names every AI model that helped write it, in full with its
// version, or says none. Each line of the answer holds the model, a colon, then the parts it wrote. The pull request
// template asks for the models after "Models:" in its "## AI models" section. Each issue form asks for them in its AI
// models field, which GitHub writes into the issue body as a "### AI models" heading followed by the answer. A
// template asks for an answer and has no way to refuse a wrong one: pull request #1349, opened on 24 December 2026 at
// 16:53 UTC before the rule, named "Claude (Anthropic)" and "ChatGPT" in the "## AI assistance" section of the old
// template.

export const DISCLOSURE_MARKER = '<!-- model-disclosure -->';

// The merge of #1343 (commit 63f69c5), which made the rule, on 24 December 2026 at 18:00:02 UTC. A pull request or an
// issue created before that instant was written under the old template, and the maintainers chose to leave those as
// their authors wrote them, so the check skips them even when their author edits them or pushes a commit later.
export const RULE_MERGED_AT = '2026-12-24T18:00:02Z';

// The sentences on a failing answer quote at most this many of its lines, each cut to this many characters, so the
// comment stays short whatever the body holds.
const QUOTED_LINES = 5;
const QUOTED_LENGTH = 80;

const MODELS_LABEL = /^\s*(?:[*_]{2})?models(?:[*_]{2})?\s*:(?:[*_]{2})?/i;
const CHECKBOX = /^\s*[-*+]\s+\[[ xX]\]/;
const BULLET = /^(?:[-*+•]|\d+[.)])\s+/;
// GitHub writes this for a form field left empty.
const NO_RESPONSE = '_No response_';

// The body as a reader sees it, one entry per line. A body edited on github.com comes with CRLF line ends. GitHub
// hides an HTML comment, and an HTML comment left open hides the rest of the body.
function visibleLines(body) {
  return (body ?? '').replace(/\r\n?/g, '\n').replace(/<!--[\s\S]*?(?:-->|$)/g, '').split('\n');
}

// The lines under the heading of the given level and name, up to the next heading of that level or above. The result
// is null when the body has no such heading.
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

// The answer in a section: the text after its "Models:" label, or the whole section when its author removed the
// label, up to the first checkbox, which in the pull request template is "I read every line of this change".
function answerLines(section) {
  const label = section.findIndex((line) => MODELS_LABEL.test(line));
  const lines = label < 0 ? section : [section[label].replace(MODELS_LABEL, ''), ...section.slice(label + 1)];
  const box = lines.findIndex((line) => CHECKBOX.test(line));
  return box < 0 ? lines : lines.slice(0, box);
}

// The lines of an answer that hold text, each without its list mark (-, *, + or 1.).
function entries(lines) {
  return lines
    .map((line) => line.trim().replace(BULLET, '').trim())
    .filter((line) => line !== '' && line !== NO_RESPONSE);
}

function isNone(entry) {
  return /^none\.?$/i.test(entry.replace(/[*_`]/g, ''));
}

// Whether one name carries a version: one of its words holds a letter and a digit, as GPT-5.5, V3.2, o3 or 4o do, or
// a word of letters comes before a number, as in Claude Opus 5.5, Gemini 3 Pro or Qwen 3. "Claude", "Claude Opus",
// "ChatGPT", "Claude (Anthropic)" and "Copilot" carry none.
export function namesVersionedModel(name) {
  const words = name.split(/[\s()[\]{},;"'`*/|<>]+/).filter(Boolean);
  return words.some((word, i) => (/\p{L}/u.test(word) && /\d/.test(word))
    || (/^\d+(?:\.\d+)*\.?$/.test(word) && /^\p{L}+$/u.test(words[i - 1] ?? '')));
}

// The separators between the names of several models before a line's colon.
const SEPARATOR = /[,;&+/]|\band\b/gi;

// A provider's id written before a model's id, as OpenRouter writes them: a lowercase word of letters, digits and
// hyphens, then a slash with no space around it, as in anthropic/claude-opus-5.5, openai/gpt-5.5 or
// meta-llama/llama-4-maverick. Its slash belongs to the model's name and separates no two models.
const PROVIDER_PATH = /(^|[\s,;&+(])([a-z][a-z0-9-]*)\/(?=[^\s/])/g;
// The slash of a provider's path while the names are split, a character of Unicode's private use area.
const JOINED = '\uE000';

// The names before a line's colon, one per model. A separator inside parentheses stays part of its name, so
// "Claude Opus 5.5 (high, thinking)" reads as one name, and so does a provider's path such as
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

// A line of the body quoted in inline code, so that an @name or a #number it holds notifies or links nothing.
function quoted(line) {
  const text = line.replace(/`/g, '\'');
  return `\`${text.length > QUOTED_LENGTH ? `${text.slice(0, QUOTED_LENGTH)}…` : text}\``;
}

function joined(items) {
  return items.length === 1 ? items[0] : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;
}

// The sentence on a line of an answer that breaks the rule, or null for a line that holds the model, a colon, then
// the parts it wrote, as the template's example "Claude Opus 5.5 medium: wrote the tests" does. The words after the
// colon say what a model wrote and never count as its name, so "Claude: wrote 3 tests" fails. Several models may
// share a line when they wrote the same parts, each with its version: "Claude Opus 5.5, GPT-5.5: reviewed the diff".
// The check reads the shape of each name alone and holds no list of the models and versions that exist, so
// "Claude Opus 9.9: wrote the tests" passes, and so does a name with a number in its words, such as "Claude for
// 2 hours: wrote the tests". A provider's path passes as one name when its provider is in lowercase, so
// "openai/gpt-5.5" passes and "ChatGPT/GPT-5.5", two names, fails on ChatGPT.
function lineProblem(line) {
  const colon = line.indexOf(':');
  const names = colon < 0 ? [] : namesOf(line.slice(0, colon));
  const parts = colon < 0 ? '' : line.slice(colon + 1).replace(/[*_`]/g, '').trim();
  if (names.length === 0 || parts === '') {
    return `The line ${quoted(line)} does not say which model wrote what: write the model with its version, a colon,`
      + ' then the parts it wrote.';
  }
  const bare = names.filter((name) => !namesVersionedModel(name));
  if (bare.length === 0) {
    return null;
  }
  const verb = bare.length === 1 ? 'names' : 'name';
  return `In the line ${quoted(line)}, ${joined(bare.map(quoted))} ${verb} no AI model with its version.`;
}

// The verdict on the lines of an answer. place is the subject of the sentence on an empty answer, such as "The AI
// models field". A failing answer gets one sentence per failing line, five at most.
function answerVerdict(lines, place) {
  const named = entries(lines);
  if (named.length === 0) {
    return { ok: false, missing: `${place} is empty.` };
  }
  if (named.length === 1 && isNone(named[0])) {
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

// The verdict on a pull request's description, read in its "## AI models" section.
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

// The verdict on an issue's body, read in the "### AI models" field its form wrote.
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

// The verdict on a pull request or an issue as the check reads it. kind is 'pull request' or 'issue', and createdAt
// is the item's created_at. An item created before the rule passes with predatesRule set, whatever its body holds.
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

// The comment the check posts on a pull request or an issue whose answer fails, with the sentence of the verdict.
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
