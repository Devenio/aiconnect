// Every reading of an answer is bounded by the length of its lines: a line of 16,000 characters of any mark, which
// a model may write or repeat from a tool's text, is read in a few milliseconds. A streaming answer reads its last
// line again at every piece, so a reading that grew with the square of the line's length froze the page.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { processorTime } from '../../../../core/src/processorTime.testing.ts';
import { answerBlocks } from './answerMarkdown.ts';

// The median time of reading `text`, after one reading that compiles the code.
function readTime(text: string): number {
  answerBlocks(text, true);
  const times = Array.from({ length: 21 }, () => processorTime(() => answerBlocks(text, true)));
  return times.sort((a, b) => a - b)[10];
}

// Read from each opening, each of these read to the same far end again: 126 ms for 16,000 [, 195 ms for
// ![a]( and 110 ms for [a]( repeated over a line of 16,000 characters. Read once, each takes under 1 ms on a quiet
// machine, and the bound leaves room for a busy one.
test('a line of 16,000 characters of marks that never close is read once', () => {
  const units = [
    '[', '![', '[a](', '![a](', '[a](x', '![a](x', '[a](<', '[a](x((', '[a](x "', '**a', '*a', '**a *b* ', '**a*b',
    '*a **b** ', '*a **b', '**a * ', '*a * ', '**a\\*', '*a\\*', '**a \\* *b\\* ', '<', '<https://a', '<mailto:a',
    '<https://a.com/x> ', '[<https://a.com>', '<br>', '<br ', '**a<br>', '[a<br>', '\x60<br> ', '**a \x60*\x60 ',
    '*a \x60**\x60 ', '**\x60*', '**\x60a\x60\x60',
  ];
  for (const unit of units) {
    const time = readTime(unit.repeat(Math.ceil(16_000 / unit.length)));
    assert.ok(time < 20, `${unit}: ${time.toFixed(2)} ms per reading`);
  }
});

// A code span closes on the next run of backticks of its own length. Searched again from each run that opens one,
// a line of \`` repeated, where each run follows an escaped backtick, was read to its end from every run: 95 ms
// for 16,000 characters on a quiet machine and 885 ms under load. Each stretch of a line is now searched once.
test('a line of 16,000 characters of backtick runs that close nothing is read once', () => {
  const units = ['\\\x60\x60', '\\\x60\x60a', 'x\\\x60\x60', '\\\x60\x60\x60', '\x60a\x60\x60', '\x60\x60a\x60'];
  const growing = Array.from({ length: 180 }, (_, length) => `\\${'\x60'.repeat(length + 1)}a`).join('');
  for (const line of [...units.map((unit) => unit.repeat(Math.ceil(16_000 / unit.length))), growing]) {
    const time = readTime(line);
    assert.ok(time < 20, `${JSON.stringify(line.slice(0, 8))}: ${time.toFixed(2)} ms per reading`);
  }
});

// Each line is read a bounded number of times, whatever it holds.
test('lines of 16,000 characters of pipes, backticks and marks are read in a few milliseconds', () => {
  const header = '| a | b |\n|---|---|\n';
  const attacks = [
    '|', '\x60', '\x60|', '|\x60', '\\|', ' | ', '| \x60a ', '>', '> ', '> > ', '|-', '\x60\x60|\x60', '\x60<br> ',
    '<br>|',
  ];
  for (const unit of attacks) {
    const line = unit.repeat(Math.ceil(16_000 / unit.length));
    for (const source of [header + line, line + '\n' + header, `${header}| ${line}\n${line}`, line]) {
      const time = readTime(source);
      assert.ok(time < 40, `${JSON.stringify(unit)}: ${time.toFixed(2)} ms per reading`);
    }
  }
});

test('a table of 2,000 rows and a quotation of 2,000 lines are read in a few milliseconds', () => {
  const rows = Array.from({ length: 2000 }, (_, index) => `| row ${index} | \x60a | b\x60 | **x** |`).join('\n');
  assert.ok(readTime(`| A | B | C |\n|---|---|---|\n${rows}`) < 100);
  assert.ok(readTime(Array.from({ length: 2000 }, (_, index) => `> line ${index}`).join('\n')) < 100);
});

// A heading's closing run is read back from the end of its line: a pattern that tried every split of a run of
// spaces between the words and the end took 6 to 10 s on the first of these lines.
test('a heading line of 16,000 characters of spaces or hashes is read in a few milliseconds', () => {
  const spaces = ' '.repeat(16_000);
  for (const line of [`# a${spaces}x`, `# a${spaces}#`, `# ${' #'.repeat(8_000)}x`, `## ${'#'.repeat(16_000)} `]) {
    const time = readTime(line);
    assert.ok(time < 20, `${JSON.stringify(line.slice(0, 8))}: ${time.toFixed(2)} ms per reading`);
  }
});

// A list item's marker and the indentation of the lines under it are read once from the start of the line.
test('a list line of 16,000 characters of spaces is read in a few milliseconds', () => {
  const spaces = ' '.repeat(16_000);
  const texts = [`- a\n\n${spaces}x`, `1.${spaces}a`, `- a\n${spaces}`, `10. a\n${'b '.repeat(8_000)}`, `-${spaces}`];
  for (const text of texts) {
    const time = readTime(text);
    assert.ok(time < 20, `${JSON.stringify(text.slice(0, 8))}: ${time.toFixed(2)} ms per reading`);
  }
});

// An item's place in the nested lists is read from the items still open, which a line of n columns holds at most
// n / 2 of, and a stray `\r` at the end of a line, which `.` skips, gave a list marker, a heading or a fence 90 ms.
test('lists nested 16,000 characters deep or wide, and lines ending in a lone \\r, are read in milliseconds', () => {
  const deep = Array.from({ length: 125 }, (_, depth) => `${' '.repeat(depth * 2)}- a`).join('\n');
  const wide = Array.from({ length: 2000 }, (_, index) => `${' '.repeat((index % 8) * 2)}${index % 3 ? '-' : '1.'} a`);
  const spaces = ' '.repeat(16_000);
  const texts = [deep, `${deep}\n${deep}`, `${deep}\n\n${' '.repeat(248)}x\n\n  y`, wide.join('\n'),
    `- ${spaces}a\r`, `1. ${spaces}a\u2028`, `# ${spaces}a\r`, `${'\x60'.repeat(16_000)}\r`];
  for (const text of texts) {
    const time = readTime(text);
    assert.ok(time < 20, `${JSON.stringify(text.slice(0, 8))}: ${time.toFixed(2)} ms per reading`);
  }
});
